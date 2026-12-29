import { isSchedulableMedia, type RestorableEntry } from "@krazitv/krazi-brain";
import type { Kysely, RawBuilder } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import {
  contentKey,
  selectContentColumns,
} from "../../media-items/persistence/content-key.js";
import type { ProgressScope } from "../contracts.js";

// A better copy of a file is another media item. These follow what a channel
// aired by its content, so a show keeps its place when files are swapped.

type Executor = Kysely<DatabaseSchema>;

/**
 * Remembers by content what each ordered show aired of the items in
 * `purgeable`, a subquery of their IDs, before a purge deletes their entries
 * and facts. An item whose facts do not say what it holds leaves nothing, and
 * neither does random, which resumes after no program. Runs inside the purge's
 * transaction.
 */
export async function recordPurgedAirings(
  trx: Executor,
  purgeable: RawBuilder<string>,
): Promise<void> {
  const aired = await selectContentColumns(trx)
    .innerJoin(
      "schedule_entries as entry",
      "entry.media_item_id",
      "media_items.id",
    )
    .select((eb) => [
      "entry.channel_id",
      "entry.media_collection_id",
      "entry.playback_mode",
      // SQLite reads the row's other columns from the entry the maximum is of.
      "entry.playback_index",
      eb.fn.max<number>("entry.sequence_number").as("sequence_number"),
    ])
    .where("media_items.id", "in", purgeable)
    .where("entry.playback_mode", "<>", "random")
    .where("entry.media_collection_id", "is not", null)
    .where("entry.playback_index", "is not", null)
    .groupBy([
      "entry.channel_id",
      "entry.media_collection_id",
      "entry.playback_mode",
      "media_items.id",
    ])
    .$narrowType<{
      media_collection_id: string;
      playback_mode: ProgressScope["playbackMode"];
      playback_index: number;
    }>()
    .execute();
  const rows = aired.flatMap((row) => {
    const content = contentKey(row);
    return content === null
      ? []
      : [
          {
            channel_id: row.channel_id,
            media_collection_id: row.media_collection_id,
            playback_mode: row.playback_mode,
            content_key: content,
            sequence_number: row.sequence_number,
            playback_index: row.playback_index,
          },
        ];
  });
  // The latest airing of a content comes last, so it is the one kept. One an
  // earlier purge recorded can be later still, when an older copy goes last.
  rows.sort((a, b) => a.sequence_number - b.sequence_number);
  for (const chunk of parameterChunks(rows)) {
    await trx
      .insertInto("purged_airings")
      .values(chunk)
      .onConflict((conflict) =>
        conflict
          .columns([
            "channel_id",
            "media_collection_id",
            "playback_mode",
            "content_key",
          ])
          .doUpdateSet((eb) => ({
            sequence_number: eb.ref("excluded.sequence_number"),
            playback_index: eb.ref("excluded.playback_index"),
          }))
          .whereRef(
            "excluded.sequence_number",
            ">",
            "purged_airings.sequence_number",
          ),
      )
      .execute();
  }
}

/** What a show aired, told by its content, and the sequence number it aired at. */
interface AiredContent {
  content_key: string;
  sequence_number: number;
  playback_index: number | null;
}

/** The program a show resumes after, once another file stands in for its own. */
type SwappedProgram = Pick<
  RestorableEntry,
  "sequenceNumber" | "mediaItemId" | "playbackIndex"
>;

/**
 * Finds the program a show resumes after when files it aired have left the
 * collection and other files of the same content are in it, and names that
 * other file. `latest` is the show's latest program whose own file is still in
 * the collection, if any. Only what aired after it, and from `fromSequence`
 * on, is looked for, so only a show that lost programs pays for reading its
 * collection. Undefined when no other file moves the show on.
 */
export async function findLatestSwappedProgram(
  trx: Executor,
  scope: ProgressScope,
  latest: { mediaItemId: string; sequenceNumber: number } | undefined,
  fromSequence: number,
  keptBefore: number | undefined,
): Promise<SwappedProgram | undefined> {
  const aired = await readAiredContent(
    trx,
    scope,
    Math.max((latest?.sequenceNumber ?? -1) + 1, fromSequence),
    keptBefore,
  );
  if (aired.length === 0) return undefined;
  const members = await selectContentColumns(trx)
    .innerJoin(
      "media_collection_items as member",
      "member.media_item_id",
      "media_items.id",
    )
    .innerJoin(
      "media_collections as collection",
      "collection.id",
      "member.media_collection_id",
    )
    .select([
      "media_items.status",
      "media_items.duration_ms",
      "collection.maintenance_mode",
    ])
    .where("member.media_collection_id", "=", scope.mediaCollectionId)
    .orderBy("member.position")
    .execute();
  const files = members.map((row) => ({
    id: row.id,
    content: contentKey(row),
    schedulable: isSchedulableMedia({
      status: row.status,
      durationMs: row.duration_ms,
    }),
  }));
  // Only a manual collection in its saved order is arranged by hand. Every
  // other order is sorted, by facts or, for a folder, by path.
  return scope.playbackMode === "chronological" &&
    members[0]?.maintenance_mode === "manual"
    ? stepOverCopies(files, aired, latest?.mediaItemId)
    : findLatestCopy(files, aired);
}

/**
 * Reads what a show aired from `fromSequence` on, latest first, from the
 * entries it still has and from what purges remembered. Leaves out programs
 * whose facts do not say what they held.
 */
async function readAiredContent(
  trx: Executor,
  { channelId, mediaCollectionId, playbackMode }: ProgressScope,
  fromSequence: number,
  keptBefore: number | undefined,
): Promise<AiredContent[]> {
  const kept = await trx
    .selectFrom("schedule_entries")
    .select(["media_item_id", "sequence_number", "playback_index"])
    .where("channel_id", "=", channelId)
    .where("media_collection_id", "=", mediaCollectionId)
    .where("playback_mode", "=", playbackMode)
    .where("sequence_number", ">=", fromSequence)
    .$if(keptBefore !== undefined, (query) =>
      query.where("starts_at", "<", keptBefore ?? 0),
    )
    .execute();
  const purged = await trx
    .selectFrom("purged_airings")
    .select(["content_key", "sequence_number", "playback_index"])
    .where("channel_id", "=", channelId)
    .where("media_collection_id", "=", mediaCollectionId)
    .where("playback_mode", "=", playbackMode)
    .where("sequence_number", ">=", fromSequence)
    .execute();
  if (kept.length === 0) {
    return purged.sort((a, b) => b.sequence_number - a.sequence_number);
  }
  const keptContent = new Map(
    (
      await selectContentColumns(trx)
        .where(
          "media_items.id",
          "in",
          jsonIdList(kept.map((entry) => entry.media_item_id)),
        )
        .execute()
    ).map((row) => [row.id, contentKey(row)]),
  );
  return [
    ...purged,
    ...kept.flatMap((entry) => {
      const content = keptContent.get(entry.media_item_id) ?? null;
      return content === null ? [] : [{ ...entry, content_key: content }];
    }),
  ].sort((a, b) => b.sequence_number - a.sequence_number);
}

/** One file of a collection, in saved order. */
interface CollectionFile {
  id: string;
  content: string | null;
  schedulable: boolean;
}

/**
 * Finds the latest of `aired` that `files` still hold, as the first file in
 * saved order when there are several. For sorted orders, where a copy goes to
 * the place of the file it replaces, in a folder's as long as its path sorts
 * there. Those cannot step over copies as a list arranged by hand does: a swap
 * that also brings an earlier episode the show never had would stop there and
 * replay what follows it.
 */
function findLatestCopy(
  files: readonly CollectionFile[],
  aired: readonly AiredContent[],
): SwappedProgram | undefined {
  const contents = new Set(aired.map((program) => program.content_key));
  const holders = new Map<string, string>();
  for (const { id, content } of files) {
    if (content !== null && contents.has(content) && !holders.has(content)) {
      holders.set(content, id);
    }
  }
  for (const program of aired) {
    const holder = holders.get(program.content_key);
    if (holder !== undefined) return swappedProgram(program, holder);
  }
  return undefined;
}

/**
 * Steps forward from the file `latestId`, or from the top of the list without
 * one, over files of what aired after it, each a later airing than the one
 * before, and returns the last. For a list arranged by hand, where a copy can
 * be anywhere: one that is not next in line, such as one added at the end, never
 * moves the show there. Wraps as playback does, and passes over files that
 * cannot air, since playback does too.
 */
function stepOverCopies(
  files: readonly CollectionFile[],
  aired: readonly AiredContent[],
  latestId: string | undefined,
): SwappedProgram | undefined {
  const latestAirings = new Map<string | null, AiredContent>();
  for (const program of aired) {
    if (!latestAirings.has(program.content_key)) {
      latestAirings.set(program.content_key, program);
    }
  }
  const start = files.findIndex((file) => file.id === latestId) + 1;
  let reached: SwappedProgram | undefined;
  for (const file of [...files.slice(start), ...files.slice(0, start)]) {
    const program = latestAirings.get(file.content);
    if (
      program !== undefined &&
      program.sequence_number > (reached?.sequenceNumber ?? -1)
    ) {
      reached = swappedProgram(program, file.id);
    } else if (file.schedulable) {
      break;
    }
  }
  return reached;
}

/** Names `mediaItemId` as the file that stands in for an aired program. */
function swappedProgram(
  program: AiredContent,
  mediaItemId: string,
): SwappedProgram {
  return {
    sequenceNumber: program.sequence_number,
    mediaItemId,
    playbackIndex: program.playback_index,
  };
}
