import type { RestorableEntry } from "@krazitv/krazi-brain";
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

/**
 * Finds the latest program of a show whose own file has left the collection
 * while another file of the same content is in it, and names that file, the
 * first in saved order when there are several. Looks at what the show aired
 * from `fromSequence` on, none of which may still be in the collection itself;
 * that is nothing for a show whose latest program is, so only a show that lost
 * programs pays for reading its collection.
 */
export async function findLatestSwappedProgram(
  trx: Executor,
  { channelId, mediaCollectionId, playbackMode }: ProgressScope,
  fromSequence: number,
  keptBefore: number | undefined,
): Promise<
  | Pick<RestorableEntry, "sequenceNumber" | "mediaItemId" | "playbackIndex">
  | undefined
> {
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
  if (kept.length === 0 && purged.length === 0) return undefined;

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
  const aired = [
    ...purged,
    ...kept.flatMap((entry) => {
      const content = keptContent.get(entry.media_item_id) ?? null;
      return content === null ? [] : [{ ...entry, content_key: content }];
    }),
  ].sort((a, b) => b.sequence_number - a.sequence_number);
  if (aired.length === 0) return undefined;

  const members = await selectContentColumns(trx)
    .innerJoin(
      "media_collection_items as member",
      "member.media_item_id",
      "media_items.id",
    )
    .where("member.media_collection_id", "=", mediaCollectionId)
    .orderBy("member.position", "desc")
    .execute();
  const holders = new Map(members.map((row) => [contentKey(row), row.id]));
  for (const program of aired) {
    const holder = holders.get(program.content_key);
    if (holder !== undefined) {
      return {
        sequenceNumber: program.sequence_number,
        mediaItemId: holder,
        playbackIndex: program.playback_index,
      };
    }
  }
  return undefined;
}
