import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import {
  canProgramByDefault,
  isSchedulableMedia,
  type ScheduleMedia,
} from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import { toSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  findChannelsPlayingCollections,
  findChannelsUsingCollections,
} from "../../media-collections/persistence/channels-using-collection.js";
import { readMemberAirability } from "../../media-collections/persistence/passed-over-members.js";
import { findUnknownMediaItemIds } from "../../media-items/persistence/media-item-repository.js";
import { readAiringAt } from "../../playout/persistence/playout-reads.js";
import { listBlockingReservations } from "../../reservations/persistence/reservation-rows.js";
import {
  loadProgrammingAssignments,
  loadScheduleMedia,
  type MemberReader,
} from "../../schedules/persistence/assignment-sources.js";
import type {
  AiringRemovedMedia,
  CatalogRemovalRefusal,
  CatalogRemovalTarget,
  ChannelLeftUnschedulable,
  ImpactRead,
} from "../contracts.js";
import { targetItemIds } from "../removal-target.js";

type Executor = Kysely<DatabaseSchema>;

/**
 * Computes what removing `target` at `now` would do, or the first refusal in
 * the API's check order. Only reads, so the preview runs it in a deferred
 * snapshot and the removal in its immediate transaction, and the two can
 * never disagree about the rules. `isScanning` is the scanner's in-memory
 * answer; a scan admitted later is refused by the scan writer's own check.
 */
export async function readRemovalImpact(
  trx: Executor,
  target: CatalogRemovalTarget,
  now: number,
  isScanning: (rootId: string) => boolean,
): Promise<ImpactRead> {
  const missing = await findMissingTarget(trx, target);
  if (missing !== undefined) return missing;
  const items = targetItemIds(target);
  const roots =
    "mediaRootId" in target
      ? [target.mediaRootId]
      : (
          await trx
            .selectFrom("media_items")
            .select("media_root_id")
            .distinct()
            .where("id", "in", items)
            .execute()
        ).map((row) => row.media_root_id);
  if (roots.some(isScanning)) {
    return { kind: "scan_in_progress" };
  }
  // Items a single-item member or an unended reservation names directly;
  // removing one would leave its programming nothing to air.
  const inUse = await trx
    .selectFrom("programming_assignment_members")
    .select(["channel_id", "media_item_id"])
    .where("source_kind", "=", "media_item")
    .where("media_item_id", "in", items)
    // A single-item member always names its item.
    .$narrowType<{ media_item_id: string }>()
    .union(
      trx
        .selectFrom("reservation_items")
        .innerJoin(
          "reservations",
          "reservations.id",
          "reservation_items.reservation_id",
        )
        .select(["reservations.channel_id", "reservation_items.media_item_id"])
        .where("reservation_items.media_item_id", "in", items)
        .where("reservations.ends_at", ">", now),
    )
    .execute();
  if (inUse.length > 0) {
    return {
      kind: "media_item_in_use",
      channelIds: sortedUnique(inUse.map((row) => row.channel_id)),
      mediaItemIds: sortedUnique(inUse.map((row) => row.media_item_id)),
      reservations: await listBlockingReservations(
        trx,
        { mediaItemIds: items },
        now,
      ),
    };
  }

  await yieldToEventLoop();
  const collectionIds = await findAffectedCollections(trx, target);
  return {
    kind: "impact",
    impact: {
      itemCount: await countRemovedItems(trx, target),
      airing: await findAiringRemovedMedia(trx, target, now),
      channelsLeftUnschedulable: await findChannelsLeftUnschedulable(
        trx,
        target,
        await findChannelsPlayingCollections(trx, collectionIds, now),
      ),
      affectedChannelIds: await findAffectedChannels(
        trx,
        target,
        now,
        collectionIds,
      ),
    },
  };
}

/**
 * Refuses a root that is unknown or already removed, or any listed item that
 * is; undefined when the whole target is in the catalog.
 */
async function findMissingTarget(
  trx: Executor,
  target: CatalogRemovalTarget,
): Promise<CatalogRemovalRefusal | undefined> {
  if ("mediaRootId" in target) {
    const root = await trx
      .selectFrom("media_roots")
      .select("id")
      .where("id", "=", target.mediaRootId)
      .where("removed_at", "is", null)
      .executeTakeFirst();
    return root === undefined
      ? { kind: "media_root_not_found", mediaRootId: target.mediaRootId }
      : undefined;
  }
  const unknown = await findUnknownMediaItemIds(trx, target.mediaItemIds);
  return unknown.length > 0
    ? { kind: "unknown_media_items", mediaItemIds: unknown }
    : undefined;
}

// Counts the cataloged items the target covers; a root's earlier removed
// items are already gone from the catalog.
async function countRemovedItems(
  trx: Executor,
  target: CatalogRemovalTarget,
): Promise<number> {
  if ("mediaItemIds" in target) return target.mediaItemIds.length;
  const { count } = await trx
    .selectFrom("media_items")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("media_root_id", "=", target.mediaRootId)
    .where("removed_at", "is", null)
    .executeTakeFirstOrThrow();
  return count;
}

/**
 * Lists enabled channels whose entry airing at `now` plays a removed item,
 * ending where any cut ends it (ADR 0015): a stored covering entry is only a
 * candidate, since a cut entry and its special both cover the instants after
 * the cut. A disabled channel transmits nothing, so nothing of it is on air.
 */
async function findAiringRemovedMedia(
  trx: Executor,
  target: CatalogRemovalTarget,
  now: number,
): Promise<AiringRemovedMedia[]> {
  const rows = await trx
    .selectFrom("schedule_entries")
    .innerJoin("channels", "channels.id", "schedule_entries.channel_id")
    .select([
      "schedule_entries.id",
      "schedule_entries.channel_id",
      "channels.number",
      "schedule_entries.media_item_id",
      "schedule_entries.title",
      "schedule_entries.ends_at",
    ])
    .where("channels.enabled", "=", toSqliteBoolean(true))
    // Makes SQLite start from each channel's unended entries, not from every
    // time each removed item ever aired.
    .where("schedule_entries.channel_id", "in", (eb) =>
      eb.selectFrom("channels as listed").select("listed.id"),
    )
    .where("schedule_entries.starts_at", "<=", now)
    .where("schedule_entries.ends_at", ">", now)
    .where("schedule_entries.media_item_id", "in", targetItemIds(target))
    .orderBy("schedule_entries.channel_id")
    .execute();
  const airing: AiringRemovedMedia[] = [];
  for (const row of rows) {
    const span = await readAiringAt(trx, row.channel_id, now);
    if (span?.kind !== "program" || span.scheduleEntryId !== row.id) continue;
    airing.push({
      channelId: row.channel_id,
      channelNumber: row.number,
      mediaItemId: row.media_item_id,
      title: row.title,
      endsAt: span.endsAt,
    });
  }
  return airing;
}

/** Lists each collection that holds a removed item. */
async function findAffectedCollections(
  trx: Executor,
  target: CatalogRemovalTarget,
): Promise<string[]> {
  const rows = await trx
    .selectFrom("media_collection_items")
    .select("media_collection_id")
    .distinct()
    .where("media_item_id", "in", targetItemIds(target))
    .execute();
  return rows.map((row) => row.media_collection_id);
}

/**
 * Lists the enabled `candidates` the removal takes off the air. Each plays a
 * collection that loses items, and is listed when some assignment can take a
 * turn now and none could once the removed items leave their collections. A
 * channel already unschedulable is not this removal's doing,
 * a disabled channel is off the air already, and another usable assignment
 * keeps a channel on the air. kraziBrain decides what is usable. The event loop
 * gets a turn before each channel, so streams keep writing while many are asked.
 */
async function findChannelsLeftUnschedulable(
  trx: Executor,
  target: CatalogRemovalTarget,
  candidates: readonly string[],
): Promise<ChannelLeftUnschedulable[]> {
  if (candidates.length === 0) return [];
  const channels = await trx
    .selectFrom("channels")
    .select(["id", "number"])
    .where("enabled", "=", toSqliteBoolean(true))
    .where("id", "in", candidates)
    .orderBy("id")
    .execute();

  const removed = new Set(
    (
      await trx
        .selectFrom("media_items")
        .select("id")
        .where("id", "in", targetItemIds(target))
        .execute()
    ).map((row) => row.id),
  );
  const readMembers = standInReader(removed);
  const left: ChannelLeftUnschedulable[] = [];
  for (const channel of channels) {
    await yieldToEventLoop();
    const before = await loadProgrammingAssignments(
      trx,
      channel.id,
      readMembers,
    );
    const after = before.map((assignment) => ({
      ...assignment,
      members: assignment.members.map((member) =>
        member.kind === "collection"
          ? {
              ...member,
              members: member.members.filter(({ id }) => !removed.has(id)),
            }
          : member,
      ),
    }));
    if (canProgramByDefault(before) && !canProgramByDefault(after)) {
      left.push({ channelId: channel.id, channelNumber: channel.number });
    }
  }
  return left;
}

/**
 * Reads of each collection only what shows whether it can still air something:
 * one schedulable member that stays and one that is removed, where it has them.
 * A usable assignment needs one schedulable member and never asks which, and
 * loading every member with its facts took seconds. Reads a collection once,
 * however many channels play it, so it serves one transaction only.
 */
function standInReader(removed: ReadonlySet<string>): MemberReader {
  const read = new Map<string, ScheduleMedia[]>();
  return async (trx, mediaCollectionId) => {
    const known = read.get(mediaCollectionId);
    if (known !== undefined) return known;
    const schedulable = (
      await readMemberAirability(trx, mediaCollectionId)
    ).filter(isSchedulableMedia);
    const standIns = [
      schedulable.find(({ mediaItemId }) => !removed.has(mediaItemId)),
      schedulable.find(({ mediaItemId }) => removed.has(mediaItemId)),
    ];
    const members = await loadScheduleMedia(
      trx,
      standIns.flatMap((member) => member?.mediaItemId ?? []),
    );
    read.set(mediaCollectionId, members);
    return members;
  };
}

/**
 * Names every channel whose schedule the removal changes: each channel with
 * an assignment, an unended reservation, or a bucket holding a collection that
 * loses items, each with a bucket naming a removed item, and each with an entry
 * on a removed item that has not ended.
 */
async function findAffectedChannels(
  trx: Executor,
  target: CatalogRemovalTarget,
  now: number,
  collectionIds: readonly string[],
): Promise<string[]> {
  const items = targetItemIds(target);
  // Asked channel by channel, SQLite reads each one's unended entries, not
  // every time each removed item ever aired.
  const scheduled = await trx
    .selectFrom("channels")
    .select("id")
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("schedule_entries")
          .select("schedule_entries.id")
          .whereRef("schedule_entries.channel_id", "=", "channels.id")
          .where("schedule_entries.ends_at", ">", now)
          .where("schedule_entries.media_item_id", "in", items),
      ),
    )
    .execute();
  return sortedUnique([
    ...(await findChannelsUsingCollections(trx, collectionIds, now)),
    ...(await findChannelsWithItemInBucket(trx, target)),
    ...scheduled.map(({ id }) => id),
  ]);
}

/**
 * Lists the channels with a bucket naming a removed item itself. Buckets can
 * name the same thousands of files on many channels, so the event loop gets a
 * turn first.
 */
async function findChannelsWithItemInBucket(
  trx: Executor,
  target: CatalogRemovalTarget,
): Promise<string[]> {
  await yieldToEventLoop();
  const rows = await trx
    .selectFrom("channel_bucket_members")
    .select("channel_id")
    .distinct()
    .where("media_item_id", "in", targetItemIds(target))
    .execute();
  return rows.map((row) => row.channel_id);
}

// One stable order for every ID list the API reports.
function sortedUnique(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort();
}
