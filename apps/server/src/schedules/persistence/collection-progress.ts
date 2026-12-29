import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import {
  type CollectionProgress,
  METADATA_PLAYBACK_MODES,
  NO_PROGRESS,
  type PlaybackMode,
  type ProgressReset,
  type RestorableEntry,
  restorePlaybackProgress,
} from "@krazitv/krazi-brain";
import type { Insertable, Kysely, RawBuilder } from "kysely";

import type { ChannelCollectionProgressTable } from "../../database/schema/channel-collection-progress-table.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { findLatestCollectionEntry } from "./schedule-repository.js";

// Every function here takes the caller's executor, as the schedule
// repository's do: progress is written only inside the schedule
// transaction that writes the entries it describes.

type Executor = Kysely<DatabaseSchema>;

/** One collection a channel plays in one playback mode. */
interface ProgressScope {
  channelId: string;
  mediaCollectionId: string;
  playbackMode: PlaybackMode;
}

/**
 * Loads the channel's progress through each collection and mode, leaving
 * out those it has none for, which start from the beginning.
 */
export async function loadProgress(
  trx: Executor,
  channelId: string,
  scopes: readonly Omit<ProgressScope, "channelId">[],
): Promise<CollectionProgress[]> {
  const loaded: CollectionProgress[] = [];
  for (const { mediaCollectionId, playbackMode } of scopes) {
    const row = await trx
      .selectFrom("channel_collection_progress")
      .select([
        "last_media_item_id",
        "last_position",
        "next_selection_index",
        "reset_count",
      ])
      .where("channel_id", "=", channelId)
      .where("media_collection_id", "=", mediaCollectionId)
      .where("playback_mode", "=", playbackMode)
      .executeTakeFirst();
    if (row === undefined) continue;
    loaded.push({
      mediaCollectionId,
      playbackMode,
      progress: {
        lastMediaItemId: row.last_media_item_id,
        lastPosition: row.last_position,
        nextSelectionIndex: row.next_selection_index,
        resetCount: row.reset_count,
      },
    });
  }
  return loaded;
}

/**
 * Sets the channel's progress through each collection and mode the deleted
 * entries drew from to what the kept schedule implies, so
 * regenerated entries continue where it ends. Runs after the deletion, so
 * every entry still on the channel is a kept one.
 */
export async function restoreDeletedProgress(
  trx: Executor,
  channelId: string,
  deletedEntries: readonly RestorableEntry[],
  now: number,
): Promise<void> {
  for (const restored of await readRestoredProgress(
    trx,
    channelId,
    deletedEntries,
  )) {
    await upsertProgress(trx, channelId, restored, now);
  }
}

/**
 * Moves every channel's progress off the removed `items`, to after its latest
 * program still in the catalog, or to the beginning without one since its last
 * reset. Regeneration restores only what it deleted entries of, so a show with
 * nothing scheduled ahead would otherwise resume at a removed item's position
 * in a list that has become shorter. Goes over progress rather than affected
 * channels, because a show taken off a channel keeps its place for its return.
 * Runs in the removal's transaction once the items are marked removed: a purge
 * leaves nothing to tell which item the progress named. Random names no item,
 * so it keeps its index.
 */
export async function restoreRemovedProgress(
  trx: Executor,
  items: RawBuilder<string>,
  now: number,
): Promise<void> {
  const rows = await trx
    .selectFrom("channel_collection_progress")
    .select([
      "channel_id",
      "media_collection_id",
      "playback_mode",
      "reset_sequence_number",
    ])
    .where("last_media_item_id", "in", items)
    .execute();
  for (const row of rows) {
    // Each search passes over every program the removal takes from a show, so
    // many shows with a long history in one go would hold up every stream.
    await yieldToEventLoop();
    const latest = await findLatestCollectionEntry(
      trx,
      row.channel_id,
      row.media_collection_id,
      row.playback_mode,
    );
    const kept =
      latest !== undefined &&
      latest.sequenceNumber >= (row.reset_sequence_number ?? 0)
        ? latest
        : undefined;
    await upsertProgressColumns(
      trx,
      {
        channelId: row.channel_id,
        mediaCollectionId: row.media_collection_id,
        playbackMode: row.playback_mode,
      },
      {
        last_media_item_id: kept?.mediaItemId ?? NO_PROGRESS.lastMediaItemId,
        last_position: kept?.playbackIndex ?? NO_PROGRESS.lastPosition,
      },
      now,
    );
  }
}

/**
 * Computes, without writing, the progress each collection and mode the
 * deleted entries drew from returns to. Kept entries are those starting
 * before `keptBefore`, or every entry on the channel without it, as after
 * a deletion; a preview passes the regeneration boundary instead of
 * deleting, so it restores exactly as regeneration would.
 */
export async function readRestoredProgress(
  trx: Executor,
  channelId: string,
  deletedEntries: readonly RestorableEntry[],
  keptBefore?: number,
): Promise<CollectionProgress[]> {
  const kept: RestorableEntry[] = [];
  const resets: ProgressReset[] = [];
  const searched = new Set<string>();
  for (const { mediaCollectionId, playbackMode } of deletedEntries) {
    if (mediaCollectionId === null || playbackMode === null) continue;
    const key = JSON.stringify([mediaCollectionId, playbackMode]);
    if (searched.has(key)) continue;
    searched.add(key);
    const latest = await findLatestCollectionEntry(
      trx,
      channelId,
      mediaCollectionId,
      playbackMode,
      keptBefore,
    );
    if (latest !== undefined) kept.push(latest);
    const reset = await trx
      .selectFrom("channel_collection_progress")
      .select(["reset_sequence_number", "reset_count"])
      .where("channel_id", "=", channelId)
      .where("media_collection_id", "=", mediaCollectionId)
      .where("playback_mode", "=", playbackMode)
      .executeTakeFirst();
    if (reset?.reset_sequence_number != null) {
      resets.push({
        mediaCollectionId,
        playbackMode,
        resetSequenceNumber: reset.reset_sequence_number,
        resetCount: reset.reset_count,
      });
    }
  }
  return restorePlaybackProgress(deletedEntries, kept, resets);
}

/**
 * Records the channel's progress through a collection in one playback mode,
 * creating the row on first use. Never touches the reset marker or count,
 * which only a reset changes.
 */
export async function upsertProgress(
  trx: Executor,
  channelId: string,
  { mediaCollectionId, playbackMode, progress }: CollectionProgress,
  now: number,
): Promise<void> {
  await upsertProgressColumns(
    trx,
    { channelId, mediaCollectionId, playbackMode },
    {
      last_media_item_id: progress.lastMediaItemId,
      last_position: progress.lastPosition,
      next_selection_index: progress.nextSelectionIndex,
    },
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
  await upsertProgressColumns(
    trx,
    scope,
    {
      last_media_item_id: NO_PROGRESS.lastMediaItemId,
      last_position: NO_PROGRESS.lastPosition,
      next_selection_index: NO_PROGRESS.nextSelectionIndex,
      reset_sequence_number: resetSequenceNumber,
      reset_count: (current?.reset_count ?? NO_PROGRESS.resetCount) + 1,
    },
    now,
  );
}

/**
 * Records the order a channel's schedule follows for a collection in a
 * metadata mode, creating the progress row from the beginning on first
 * use. Never touches progress itself.
 */
export async function recordOrderFingerprint(
  trx: Executor,
  scope: ProgressScope,
  orderFingerprint: string,
  now: number,
): Promise<void> {
  await upsertProgressColumns(
    trx,
    scope,
    { order_fingerprint: orderFingerprint },
    now,
  );
}

// Writes `columns` to one channel, collection, and mode's progress row; a
// new row starts every column it is not given from the beginning.
async function upsertProgressColumns(
  trx: Executor,
  key: ProgressScope,
  columns: Partial<
    Pick<
      Insertable<ChannelCollectionProgressTable>,
      | "last_media_item_id"
      | "last_position"
      | "next_selection_index"
      | "reset_sequence_number"
      | "reset_count"
      | "order_fingerprint"
    >
  >,
  now: number,
): Promise<void> {
  const written = { ...columns, updated_at: now };
  await trx
    .insertInto("channel_collection_progress")
    .values({
      channel_id: key.channelId,
      media_collection_id: key.mediaCollectionId,
      playback_mode: key.playbackMode,
      last_media_item_id: NO_PROGRESS.lastMediaItemId,
      last_position: NO_PROGRESS.lastPosition,
      next_selection_index: NO_PROGRESS.nextSelectionIndex,
      ...written,
    })
    .onConflict((conflict) =>
      conflict
        .columns(["channel_id", "media_collection_id", "playback_mode"])
        .doUpdateSet(written),
    )
    .execute();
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
