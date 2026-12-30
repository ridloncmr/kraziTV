import { isDeepStrictEqual } from "node:util";

import {
  type CollectionProgress,
  METADATA_PLAYBACK_MODES,
  NO_PROGRESS,
  type PlaybackMode,
  type ProgressSource,
  type RestorableEntry,
  restorePlaybackProgress,
} from "@krazitv/krazi-brain";
import { type Insertable, type Kysely, sql } from "kysely";

import type { ChannelCollectionProgressTable } from "../../database/schema/channel-collection-progress-table.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import type { ProgressScope } from "../contracts.js";
import {
  findLatestSwappedProgram,
  readAiredContents,
} from "./aired-content.js";

// Every function here takes the caller's executor, as the schedule
// repository's do: progress is written only inside the schedule
// transaction that writes the entries it describes.

type Executor = Kysely<DatabaseSchema>;

/** One collection in one mode, as one channel plays it. */
type ShowScope = Omit<ProgressScope, "channelId">;

/**
 * Loads the channel's progress through each collection and mode, leaving
 * out those it has none for, which start from the beginning.
 */
export async function loadProgress(
  trx: Executor,
  channelId: string,
  scopes: readonly ShowScope[],
): Promise<CollectionProgress[]> {
  const rows = await trx
    .selectFrom("channel_collection_progress")
    .select([
      "media_collection_id",
      "playback_mode",
      "last_media_item_id",
      "last_position",
      "next_selection_index",
      "reset_count",
    ])
    .where("channel_id", "=", channelId)
    .execute();
  const stored = new Map(
    rows.map((row) => {
      const entry: CollectionProgress = {
        mediaCollectionId: row.media_collection_id,
        playbackMode: row.playback_mode,
        progress: {
          lastMediaItemId: row.last_media_item_id,
          lastPosition: row.last_position,
          nextSelectionIndex: row.next_selection_index,
          resetCount: row.reset_count,
        },
      };
      return [progressKey(entry), entry];
    }),
  );
  return scopes.flatMap((scope) => stored.get(progressKey(scope)) ?? []);
}

/** Names one collection in one mode, to look a channel's progress up by. */
export function progressKey(scope: ShowScope): string {
  return `${scope.mediaCollectionId}\u0000${scope.playbackMode}`;
}

/**
 * Sets where the channel resumes in every collection and mode to what the kept
 * schedule implies (`restorePlaybackProgress`), so regenerated entries
 * continue where it ends. Runs after the deletion, so every entry still on the
 * channel is a kept one.
 */
export async function restoreProgress(
  trx: Executor,
  channelId: string,
  deletedEntries: readonly RestorableEntry[],
  now: number,
): Promise<void> {
  const restored = await readRestoredProgress(trx, channelId, deletedEntries);
  // Each comes from its stored row, so the two lists match one to one. Most
  // shows already are where they resume, and a write costs more than a read.
  const stored = await loadProgress(trx, channelId, restored);
  const moved = restored.filter(
    (progress, index) => !isDeepStrictEqual(progress, stored[index]),
  );
  await upsertProgress(trx, channelId, moved, now);
}

/**
 * Computes, without writing, the progress a regeneration would restore.
 * Kept entries are those starting before `keptBefore`, or every entry on the
 * channel without it, as after a deletion; a preview passes the regeneration
 * boundary instead of deleting, so it restores exactly as regeneration would.
 */
export async function readRestoredProgress(
  trx: Executor,
  channelId: string,
  deletedEntries: readonly RestorableEntry[],
  keptBefore?: number,
): Promise<CollectionProgress[]> {
  return restorePlaybackProgress(
    await readProgressSources(trx, channelId, keptBefore),
    deletedEntries,
  );
}

/**
 * Reads what each of the channel's progress rows is worked out from. Every
 * entry drawn from a collection has a row, since generation writes both
 * together. The search for the latest kept entry walks back through one
 * show's history only as far as its first program still in the collection.
 * Only what an ordered show aired after that has left the collection, and is
 * looked for there as another file.
 */
async function readProgressSources(
  trx: Executor,
  channelId: string,
  keptBefore: number | undefined,
): Promise<ProgressSource[]> {
  const rows = await trx
    .selectFrom("channel_collection_progress as progress")
    .leftJoin("schedule_entries as latest", (join) =>
      join.on("latest.id", "=", (eb) =>
        eb
          .selectFrom("schedule_entries as kept")
          .select("kept.id")
          .whereRef("kept.channel_id", "=", "progress.channel_id")
          .whereRef(
            "kept.media_collection_id",
            "=",
            "progress.media_collection_id",
          )
          .whereRef("kept.playback_mode", "=", "progress.playback_mode")
          .$if(keptBefore !== undefined, (query) =>
            query.where("kept.starts_at", "<", keptBefore ?? 0),
          )
          .where((inner) =>
            inner.exists(
              inner
                .selectFrom("media_collection_items as member")
                .select("member.media_item_id")
                .whereRef(
                  "member.media_collection_id",
                  "=",
                  "progress.media_collection_id",
                )
                .whereRef("member.media_item_id", "=", "kept.media_item_id"),
            ),
          )
          .orderBy("kept.sequence_number", "desc")
          .limit(1),
      ),
    )
    .select([
      "progress.media_collection_id",
      "progress.playback_mode",
      "progress.reset_sequence_number",
      "progress.reset_count",
      "latest.sequence_number",
      "latest.media_item_id",
      "latest.playback_index",
    ])
    .where("progress.channel_id", "=", channelId)
    .execute();
  const shows = rows.map((row) => {
    const resetSequence = row.reset_sequence_number ?? 0;
    // One from before the reset no longer places the show.
    const latest =
      row.sequence_number === null ||
      row.media_item_id === null ||
      row.sequence_number < resetSequence
        ? undefined
        : {
            sequenceNumber: row.sequence_number,
            mediaItemId: row.media_item_id,
            playbackIndex: row.playback_index,
          };
    return {
      mediaCollectionId: row.media_collection_id,
      playbackMode: row.playback_mode,
      resetSequenceNumber: row.reset_sequence_number,
      resetCount: row.reset_count,
      latest,
      fromSequence: Math.max((latest?.sequenceNumber ?? -1) + 1, resetSequence),
    };
  });
  const aired = await readAiredContents(trx, channelId, shows, keptBefore);
  const sources: ProgressSource[] = [];
  for (const [index, show] of shows.entries()) {
    const scope = {
      mediaCollectionId: show.mediaCollectionId,
      playbackMode: show.playbackMode,
    };
    const swapped = await findLatestSwappedProgram(
      trx,
      scope,
      show.latest,
      aired.get(index) ?? [],
    );
    const found = swapped ?? show.latest;
    sources.push({
      ...scope,
      resetSequenceNumber: show.resetSequenceNumber,
      resetCount: show.resetCount,
      latestKept: found === undefined ? undefined : { ...scope, ...found },
    });
  }
  return sources;
}

/**
 * Records the channel's progress through each listed collection and mode,
 * creating a row on first use. Never touches a reset marker or count, which
 * only a reset changes.
 */
export async function upsertProgress(
  trx: Executor,
  channelId: string,
  entries: readonly CollectionProgress[],
  now: number,
): Promise<void> {
  await upsertProgressColumns(
    trx,
    channelId,
    entries.map(({ progress, ...scope }) => ({
      ...scope,
      columns: {
        last_media_item_id: progress.lastMediaItemId,
        last_position: progress.lastPosition,
        next_selection_index: progress.nextSelectionIndex,
      },
    })),
    now,
  );
}

/**
 * Starts a channel's progress through a collection in one mode over from
 * the beginning, counting the reset so random's seed gives a new order,
 * and marks the first entry generated afterwards so restoration never
 * returns to pre-reset progress.
 */
export async function resetProgress(
  trx: Executor,
  scope: ProgressScope,
  resetSequenceNumber: number,
  now: number,
): Promise<void> {
  const current = await trx
    .selectFrom("channel_collection_progress")
    .select("reset_count")
    .where("channel_id", "=", scope.channelId)
    .where("media_collection_id", "=", scope.mediaCollectionId)
    .where("playback_mode", "=", scope.playbackMode)
    .executeTakeFirst();
  const columns = {
    last_media_item_id: NO_PROGRESS.lastMediaItemId,
    last_position: NO_PROGRESS.lastPosition,
    next_selection_index: NO_PROGRESS.nextSelectionIndex,
    reset_sequence_number: resetSequenceNumber,
    reset_count: (current?.reset_count ?? NO_PROGRESS.resetCount) + 1,
  };
  await upsertProgressColumns(
    trx,
    scope.channelId,
    [{ ...scope, columns }],
    now,
  );
}

/**
 * Records the order a channel's schedule follows for each listed collection in
 * a metadata mode, creating a progress row from the beginning on first use.
 * Never touches progress itself.
 */
export async function recordOrderFingerprints(
  trx: Executor,
  channelId: string,
  orders: readonly (ShowScope & { fingerprint: string })[],
  now: number,
): Promise<void> {
  await upsertProgressColumns(
    trx,
    channelId,
    orders.map(({ fingerprint, ...scope }) => ({
      ...scope,
      columns: { order_fingerprint: fingerprint },
    })),
    now,
  );
}

/**
 * Writes `columns` to each listed progress row of one channel; a new row starts
 * every column it is not given from the beginning. One statement for them all,
 * since a channel can play a hundred shows and every other database read waits
 * for its transaction.
 */
async function upsertProgressColumns<
  Column extends Exclude<
    keyof ChannelCollectionProgressTable,
    "channel_id" | "media_collection_id" | "playback_mode" | "updated_at"
  >,
>(
  trx: Executor,
  channelId: string,
  rows: readonly (ShowScope & {
    columns: Pick<Insertable<ChannelCollectionProgressTable>, Column>;
  })[],
  now: number,
): Promise<void> {
  for (const chunk of parameterChunks(rows)) {
    const written = ["updated_at", ...Object.keys(chunk[0]?.columns ?? {})];
    await trx
      .insertInto("channel_collection_progress")
      .values(
        chunk.map(({ mediaCollectionId, playbackMode, columns }) => ({
          channel_id: channelId,
          media_collection_id: mediaCollectionId,
          playback_mode: playbackMode,
          last_media_item_id: NO_PROGRESS.lastMediaItemId,
          last_position: NO_PROGRESS.lastPosition,
          next_selection_index: NO_PROGRESS.nextSelectionIndex,
          updated_at: now,
          ...columns,
        })),
      )
      .onConflict((conflict) =>
        conflict
          .columns(["channel_id", "media_collection_id", "playback_mode"])
          .doUpdateSet(
            Object.fromEntries(
              written.map((column) => [column, sql.ref(`excluded.${column}`)]),
            ),
          ),
      )
      .execute();
  }
}

/**
 * Lists every collection a channel plays in a metadata mode, through an
 * assignment or a reservation that has not ended by `now`, once each, in
 * channel and collection order, with the order fingerprint its channel's
 * schedule records, or null before one.
 */
export async function listMetadataOrderedMembers(
  trx: Executor,
  now: number,
): Promise<(ProgressScope & { recordedFingerprint: string | null })[]> {
  const assigned = await trx
    .selectFrom("programming_assignment_members as member")
    .innerJoin(
      "programming_source_assignments as assignment",
      "assignment.id",
      "member.assignment_id",
    )
    .leftJoin("channel_collection_progress as progress", (join) =>
      join
        .onRef("progress.channel_id", "=", "member.channel_id")
        .onRef(
          "progress.media_collection_id",
          "=",
          "member.media_collection_id",
        )
        .onRef("progress.playback_mode", "=", "assignment.playback_mode"),
    )
    .select([
      "member.channel_id",
      "member.media_collection_id",
      "assignment.playback_mode",
      "progress.order_fingerprint",
    ])
    .where("assignment.playback_mode", "in", METADATA_PLAYBACK_MODES)
    .where("member.source_kind", "=", "collection")
    // A metadata-mode collection member always names both.
    .$narrowType<{ media_collection_id: string; playback_mode: PlaybackMode }>()
    .execute();
  const reserved = await trx
    .selectFrom("reservations as reservation")
    .leftJoin("channel_collection_progress as progress", (join) =>
      join
        .onRef("progress.channel_id", "=", "reservation.channel_id")
        .onRef(
          "progress.media_collection_id",
          "=",
          "reservation.media_collection_id",
        )
        .onRef("progress.playback_mode", "=", "reservation.playback_mode"),
    )
    .select([
      "reservation.channel_id",
      "reservation.media_collection_id",
      "reservation.playback_mode",
      "progress.order_fingerprint",
    ])
    .where("reservation.playback_mode", "in", METADATA_PLAYBACK_MODES)
    .where("reservation.ends_at", ">", now)
    // A collection reservation always names both.
    .$narrowType<{ media_collection_id: string; playback_mode: PlaybackMode }>()
    .execute();
  const scopes = new Map(
    [...assigned, ...reserved].map((row) => [
      JSON.stringify([
        row.channel_id,
        row.media_collection_id,
        row.playback_mode,
      ]),
      row,
    ]),
  );
  return [...scopes.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, row]) => ({
      channelId: row.channel_id,
      mediaCollectionId: row.media_collection_id,
      playbackMode: row.playback_mode,
      recordedFingerprint: row.order_fingerprint,
    }));
}
