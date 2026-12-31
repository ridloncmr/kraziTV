import type {
  BlockSource,
  GeneratedBlock,
  LatestTurn,
  RotationCheckpoint,
  SettingOrigins,
} from "@krazitv/krazi-brain";
import { findRegenerationBoundary } from "@krazitv/krazi-brain";
import type { Kysely, Selectable } from "kysely";

import {
  fromSqliteBoolean,
  toSqliteBoolean,
} from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { ProgrammingBlockTable } from "../../database/schema/programming-block-table.js";
import { findAiringItem } from "../../playout/persistence/playout-reads.js";

// Every function here takes the caller's executor: blocks are written only
// inside the schedule transaction that writes their entries.

type Executor = Kysely<DatabaseSchema>;

/**
 * Loads the channel's latest kept block with how much of its turn aired,
 * counting programs a purge has since deleted, so generation can continue
 * that turn or advance the rotation past it. Undefined before the channel's
 * first turn. Kept means starting before `keptBefore` when a preview passes the
 * boundary it would regenerate from; otherwise every block and entry is kept.
 */
export async function loadLatestTurn(
  trx: Executor,
  channelId: string,
  keptBefore?: number,
): Promise<LatestTurn | undefined> {
  let blocks = trx
    .selectFrom("programming_blocks")
    .selectAll()
    .where("channel_id", "=", channelId);
  if (keptBefore !== undefined) {
    blocks = blocks.where("starts_at", "<", keptBefore);
  }
  const row = await blocks
    .orderBy("starts_at", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  let entries = trx
    .selectFrom("schedule_entries")
    .select(["media_item_id", "duration_ms"])
    .where("programming_block_id", "=", row.id);
  if (keptBefore !== undefined) {
    entries = entries.where("starts_at", "<", keptBefore);
  }
  const aired = await entries.orderBy("sequence_number").execute();
  return {
    block: toGeneratedBlock(row),
    airedMediaItemIds: aired.map((entry) => entry.media_item_id),
    airedPrograms: row.purged_programs + aired.length,
    airedMs: aired.reduce(
      (total, entry) => total + entry.duration_ms,
      row.purged_ms,
    ),
  };
}

/**
 * Finds the turn a change at `effectiveNow` would leave started: the latest
 * block kept at the regeneration boundary the change's own transaction
 * will regenerate from, with that boundary, where its next program would
 * start. Undefined before the channel's first turn.
 */
export async function findStartedTurn(
  trx: Executor,
  channelId: string,
  effectiveNow: number,
): Promise<{ block: GeneratedBlock; boundary: number } | undefined> {
  const boundary = findRegenerationBoundary(
    await findAiringItem(trx, channelId, effectiveNow),
    effectiveNow,
  );
  const latest = await loadLatestTurn(trx, channelId, boundary);
  return latest === undefined ? undefined : { block: latest.block, boundary };
}

/**
 * Ends a started turn after the airing program, so generation moves on
 * instead of continuing it. Its rotation, and a marathon's cooldown
 * reset, stand as served.
 */
export async function markTurnEnded(
  trx: Executor,
  blockId: string,
): Promise<void> {
  await trx
    .updateTable("programming_blocks")
    .set({ ended_by_edit: toSqliteBoolean(true) })
    .where("id", "=", blockId)
    .execute();
}

/**
 * Ends an assignment's started turn after the airing program, for a mode or
 * stretch edit, if the started turn is the assignment's.
 */
export async function endStartedTurn(
  trx: Executor,
  channelId: string,
  assignmentId: string,
  effectiveNow: number,
): Promise<void> {
  const started = await findStartedTurn(trx, channelId, effectiveNow);
  if (started?.block.assignmentId !== assignmentId) return;
  await markTurnEnded(trx, started.block.id);
}

/** Inserts the blocks one chunk generated, before the entries that reference them. */
export async function insertBlocks(
  trx: Executor,
  channelId: string,
  blocks: readonly GeneratedBlock[],
  now: number,
): Promise<void> {
  if (blocks.length === 0) return;
  await trx
    .insertInto("programming_blocks")
    .values(
      blocks.map((block) => ({
        id: block.id,
        channel_id: channelId,
        assignment_id: block.assignmentId,
        reservation_id: block.reservationId,
        infomercial_window: toSqliteBoolean(block.isInfomercialWindow === true),
        ...toSourceColumns(block),
        round_number: block.roundNumber,
        turn_index: block.turnIndex,
        starts_at: block.startsAt,
        resolved_kind: block.size?.kind ?? null,
        resolved_value: block.size?.value ?? null,
        marathon: toSqliteBoolean(block.marathon),
        winning_rule_id: block.winningRuleId,
        context_key: block.checkpoint.activeContext,
        setting_origins: JSON.stringify(block.settingOrigins),
        ended_by_edit: toSqliteBoolean(block.endedByEdit),
        checkpoint: JSON.stringify(block.checkpoint),
        created_at: now,
        updated_at: now,
      })),
    )
    .execute();
}

/**
 * Deletes the channel's blocks starting at or after `from` that no entry
 * holds any more, after regeneration deleted their entries from there. A
 * block that started earlier took its turn, so it stays even when a purge
 * has deleted every entry it aired: its checkpoint still restores the
 * rotation.
 */
export async function deleteEmptyBlocks(
  trx: Executor,
  channelId: string,
  from: number,
): Promise<void> {
  await trx
    .deleteFrom("programming_blocks")
    .where("channel_id", "=", channelId)
    .where("starts_at", ">=", from)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("schedule_entries")
            .select("schedule_entries.id")
            .whereRef(
              "schedule_entries.programming_block_id",
              "=",
              "programming_blocks.id",
            ),
        ),
      ),
    )
    .execute();
}

// Flattens a block's member into the columns the table check expects. A
// rotation turn always has its source. A reservation's media-item list has none,
// which its reservation names instead, nor has the infomercial window, which its
// mark names, so each stores as an item kind with no item, like one whose item
// was deleted.
function toSourceColumns({
  source,
  reservationId,
  isInfomercialWindow,
}: Pick<GeneratedBlock, "source" | "reservationId" | "isInfomercialWindow">) {
  if (source === null) {
    if (reservationId === null && isInfomercialWindow !== true) {
      throw new Error("a generated block must name the member that took it");
    }
    return {
      source_kind: "media_item" as const,
      media_collection_id: null,
      media_item_id: null,
      playback_mode: null,
    };
  }
  return source.kind === "collection"
    ? {
        source_kind: "collection" as const,
        media_collection_id: source.mediaCollectionId,
        media_item_id: null,
        playback_mode: source.playbackMode,
      }
    : {
        source_kind: "media_item" as const,
        media_collection_id: null,
        media_item_id: source.mediaItemId,
        playback_mode: null,
      };
}

// Reads a block row back, with a deleted source as null.
function toGeneratedBlock(
  row: Selectable<ProgrammingBlockTable>,
): GeneratedBlock {
  return {
    id: row.id,
    assignmentId: row.assignment_id,
    reservationId: row.reservation_id,
    ...(fromSqliteBoolean(row.infomercial_window)
      ? { isInfomercialWindow: true }
      : {}),
    source: toBlockSource(row),
    roundNumber: row.round_number,
    turnIndex: row.turn_index,
    startsAt: row.starts_at,
    size:
      row.resolved_kind === null || row.resolved_value === null
        ? null
        : { kind: row.resolved_kind, value: row.resolved_value },
    marathon: fromSqliteBoolean(row.marathon),
    winningRuleId: row.winning_rule_id,
    settingOrigins: JSON.parse(row.setting_origins) as SettingOrigins,
    endedByEdit: fromSqliteBoolean(row.ended_by_edit),
    // Migration 024 rewrote every stored checkpoint into this shape.
    checkpoint: JSON.parse(row.checkpoint) as RotationCheckpoint,
  };
}

// Rebuilds a block's member, or null once its collection or item is deleted.
function toBlockSource(
  row: Selectable<ProgrammingBlockTable>,
): BlockSource | null {
  if (
    row.source_kind === "collection" &&
    row.media_collection_id !== null &&
    row.playback_mode !== null
  ) {
    return {
      kind: "collection",
      mediaCollectionId: row.media_collection_id,
      playbackMode: row.playback_mode,
    };
  }
  if (row.source_kind === "media_item" && row.media_item_id !== null) {
    return { kind: "media_item", mediaItemId: row.media_item_id };
  }
  return null;
}
