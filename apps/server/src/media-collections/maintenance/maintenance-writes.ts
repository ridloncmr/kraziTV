import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import {
  METADATA_PLAYBACK_MODES,
  orderFingerprint,
} from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { ScheduleInputChange } from "../../schedules/contracts.js";
import { loadCollectionMembers } from "../../schedules/persistence/assignment-sources.js";
import {
  listMetadataOrderedMembers,
  progressKey,
  recordOrderFingerprints,
} from "../../schedules/persistence/collection-progress.js";
import { readMatchableItems } from "../criteria/matchable-items.js";
import { reconcileCollection } from "./reconcile-collection.js";

/**
 * One maintenance pass as a schedule input change. Mode, criteria, and facts
 * are all read inside the change's immediate transaction, the same one the
 * membership is written in, so no decision committed before the pass can be
 * undone by it: a deleted or converted collection is simply not read, and a
 * removed item never matches. Membership is written, and its channels
 * named, only where it differs, so a pass that changes nothing regenerates
 * nothing and advances no schedule revision.
 */
export function maintenanceChange(): ScheduleInputChange<void> {
  return async (trx, now) => {
    const collections = await trx
      .selectFrom("media_collections")
      .select(["id", "criterion"])
      .where("maintenance_mode", "=", "automatic")
      .orderBy("id")
      .execute();
    if (collections.length === 0) {
      return { value: undefined, affectedChannelIds: [] };
    }
    const items = await readMatchableItems(trx);
    const affectedChannelIds: string[] = [];
    for (const collection of collections) {
      affectedChannelIds.push(
        ...(await reconcileCollection(trx, collection, items, now)),
      );
    }
    return { value: undefined, affectedChannelIds };
  };
}

/**
 * One check of every collection a channel plays in a metadata mode,
 * as a schedule input change. Each one's order is recomputed from facts read inside the change's
 * immediate transaction and compared with the order its channel's schedule
 * recorded. Only a channel whose order differs is named and its new order
 * recorded, so a metadata write that changes no order regenerates nothing,
 * and a channel generation skips, such as a disabled one, is not checked
 * again until its order changes once more. Each order is worked out once,
 * however many channels follow it, since every other database read, a channel
 * changing programs included, waits for this to end.
 */
export function orderingChange(): ScheduleInputChange<void> {
  return async (trx, now) => {
    const affectedChannelIds: string[] = [];
    const fingerprints = new Map<string, string | null>();
    for (const {
      recordedFingerprint,
      ...scope
    } of await listMetadataOrderedMembers(trx, now)) {
      const order = progressKey(scope);
      let fingerprint = fingerprints.get(order);
      if (fingerprint === undefined) {
        const members = await loadCollectionMembers(
          trx,
          scope.mediaCollectionId,
        );
        // Ordering a large collection takes a turn of its own.
        await yieldToEventLoop();
        fingerprint = orderFingerprint(members, scope.playbackMode);
        fingerprints.set(order, fingerprint);
      }
      if (fingerprint === null || fingerprint === recordedFingerprint) {
        continue;
      }
      const { channelId, ...show } = scope;
      await recordOrderFingerprints(
        trx,
        channelId,
        [{ ...show, fingerprint }],
        now,
      );
      affectedChannelIds.push(scope.channelId);
    }
    return { value: undefined, affectedChannelIds };
  };
}

/**
 * Whether any assignment or reservation orders by metadata, read before
 * taking write authority so a channel lineup with none never queues behind
 * the schedule lock. Skipping is safe: one given such a mode later records
 * its order when its schedule regenerates.
 */
export async function hasMetadataOrderedProgramming(
  db: Kysely<DatabaseSchema>,
): Promise<boolean> {
  const row = await db
    .selectFrom("programming_source_assignments")
    .select("id")
    .where("playback_mode", "in", METADATA_PLAYBACK_MODES)
    .union(
      db
        .selectFrom("reservations")
        .select("id")
        .where("playback_mode", "in", METADATA_PLAYBACK_MODES),
    )
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Whether any collection is automatic, read before a pass takes write
 * authority so a catalog with none never queues behind the schedule lock.
 * Skipping is safe: a collection created after this read matched committed
 * facts in its own immediate transaction, so it is already current.
 */
export async function hasAutomaticCollections(
  db: Kysely<DatabaseSchema>,
): Promise<boolean> {
  const row = await db
    .selectFrom("media_collections")
    .select("id")
    .where("maintenance_mode", "=", "automatic")
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Records why a whole pass failed on every automatic collection, keeping
 * each one's last successful maintenance time, so a card shows how stale
 * its membership is. Runs outside the failed pass's rolled-back transaction.
 */
export async function recordMaintenanceFailure(
  db: Kysely<DatabaseSchema>,
  message: string,
): Promise<void> {
  await db
    .updateTable("media_collections")
    .set({ maintenance_error: message })
    .where("maintenance_mode", "=", "automatic")
    .execute();
}
