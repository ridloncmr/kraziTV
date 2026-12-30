import { isSchedulableMedia, type RestorableEntry } from "@krazitv/krazi-brain";
import { sql, type Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import {
  contentKey,
  selectContentColumns,
} from "../../media-items/persistence/content-key.js";
import type { ProgressScope } from "../contracts.js";
import { sharedReads } from "./shared-reads.js";

// A better copy of a file is another media item. These follow what a channel
// aired by its content, so a show keeps its place when files are swapped.

type Executor = Kysely<DatabaseSchema>;

/**
 * Remembers by content what each ordered show aired in `entries` before a purge
 * deletes them and their items' facts. An item whose facts do not say what it
 * holds leaves nothing, and neither does random, which resumes after no
 * program. Runs inside the purge's transaction, in two statements however many
 * entries there are.
 */
export async function recordPurgedAirings(
  trx: Executor,
  entries: readonly { id: string; mediaItemId: string }[],
): Promise<void> {
  const contents = await readContents(trx, [
    ...new Set(entries.map(({ mediaItemId }) => mediaItemId)),
  ]);
  const airings = entries.flatMap(({ id, mediaItemId }) => {
    const content = contents.get(mediaItemId) ?? null;
    return content === null ? [] : [{ id, content }];
  });
  // SQLite reads the playback index from the row the maximum is of, so each
  // content keeps its latest airing. One an earlier purge recorded can be later
  // still, when an older copy goes last.
  await sql`
    insert into purged_airings (
      channel_id, media_collection_id, playback_mode, content_key,
      sequence_number, playback_index
    )
    select
      entry.channel_id, entry.media_collection_id, entry.playback_mode,
      airing.value ->> 'content', max(entry.sequence_number), entry.playback_index
    from json_each(${JSON.stringify(airings)}) as airing
    cross join schedule_entries as entry on entry.id = airing.value ->> 'id'
    where entry.playback_mode <> 'random'
      and entry.media_collection_id is not null
      and entry.playback_index is not null
    group by 1, 2, 3, 4
    on conflict (channel_id, media_collection_id, playback_mode, content_key)
    do update set
      sequence_number = excluded.sequence_number,
      playback_index = excluded.playback_index
    where excluded.sequence_number > purged_airings.sequence_number
  `.execute(trx);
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
 * the collection, if any, and `aired` what it aired after that, latest first,
 * so only a show that lost programs pays for reading its collection. Undefined
 * when no other file moves the show on.
 */
export async function findLatestSwappedProgram(
  trx: Executor,
  scope: Omit<ProgressScope, "channelId">,
  latest: { mediaItemId: string; sequenceNumber: number } | undefined,
  aired: readonly AiredContent[],
): Promise<SwappedProgram | undefined> {
  if (aired.length === 0) return undefined;
  const { files, isManual } = await readCollectionFiles(
    trx,
    scope.mediaCollectionId,
  );
  // Only a manual collection in its saved order is arranged by hand. Every
  // other order is sorted, by facts or, for a folder, by path.
  return scope.playbackMode === "chronological" && isManual
    ? stepOverCopies(files, aired, latest?.mediaItemId)
    : findLatestCopy(files, aired);
}

/** A collection's files, in saved order, and whether the owner arranges them. */
interface CollectionFiles {
  files: readonly CollectionFile[];
  isManual: boolean;
}

const sharedFiles = sharedReads<CollectionFiles>();

/** Reads what each file of a collection holds, for every channel that plays it. */
async function readCollectionFiles(
  trx: Executor,
  mediaCollectionId: string,
): Promise<CollectionFiles> {
  const shared = sharedFiles(trx);
  const known = shared.get(mediaCollectionId);
  if (known !== undefined) return known;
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
    .where("member.media_collection_id", "=", mediaCollectionId)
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
  const read = { files, isManual: members[0]?.maintenance_mode === "manual" };
  shared.set(mediaCollectionId, read);
  return read;
}

const sharedContents = sharedReads<string | null>();

/** Reads what each listed item holds, by ID, asking only for those not known yet. */
async function readContents(
  trx: Executor,
  mediaItemIds: readonly string[],
): Promise<ReadonlyMap<string, string | null>> {
  const contents = sharedContents(trx);
  const unknown = mediaItemIds.filter((id) => !contents.has(id));
  if (unknown.length === 0) return contents;
  const rows = await selectContentColumns(trx)
    .where("media_items.id", "in", jsonIdList(unknown))
    .execute();
  for (const row of rows) contents.set(row.id, contentKey(row));
  return contents;
}

/** One of a channel's shows, and the sequence number to read what it aired from. */
interface AiredShow extends Omit<ProgressScope, "channelId"> {
  fromSequence: number;
}

/**
 * Reads what each ordered one of a channel's `shows` aired, latest first, from
 * the entries it still has and from what purges remembered, by its place in the
 * list. Leaves out random shows, which resume after no program, and programs
 * whose facts do not say what they held. One read for them all, since a channel
 * can play a hundred shows and every other database read waits meanwhile.
 */
export async function readAiredContents(
  trx: Executor,
  channelId: string,
  shows: readonly AiredShow[],
  keptBefore: number | undefined,
): Promise<ReadonlyMap<number, AiredContent[]>> {
  const wanted = sql`json_each(${JSON.stringify(
    shows.map(({ mediaCollectionId, playbackMode, fromSequence }) => ({
      mediaCollectionId,
      playbackMode,
      fromSequence,
    })),
  )}) as show`;
  // Joined from the shows, so SQLite seeks each one's airings by its index.
  const airedByShow = sql`
    aired.channel_id = ${channelId}
    and aired.media_collection_id = show.value ->> 'mediaCollectionId'
    and aired.playback_mode = show.value ->> 'playbackMode'
    and aired.sequence_number >= show.value ->> 'fromSequence'
    and aired.playback_mode <> 'random'
  `;
  const { rows: kept } = await sql<
    Omit<AiredContent, "content_key"> & { show: number; media_item_id: string }
  >`
    select show.key as show, aired.media_item_id, aired.sequence_number,
      aired.playback_index
    from ${wanted}
    cross join schedule_entries as aired on ${airedByShow}
      and aired.starts_at < ${keptBefore ?? Number.MAX_SAFE_INTEGER}
  `.execute(trx);
  const { rows: purged } = await sql<AiredContent & { show: number }>`
    select show.key as show, aired.content_key, aired.sequence_number,
      aired.playback_index
    from ${wanted} cross join purged_airings as aired on ${airedByShow}
  `.execute(trx);
  const contents = await readContents(trx, [
    ...new Set(kept.map((entry) => entry.media_item_id)),
  ]);
  const aired = [
    ...purged,
    ...kept.flatMap((entry) => {
      const content = contents.get(entry.media_item_id) ?? null;
      return content === null ? [] : [{ ...entry, content_key: content }];
    }),
  ].sort((a, b) => b.sequence_number - a.sequence_number);
  return Map.groupBy(aired, ({ show }) => show);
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
