import { CLIP_TYPES, isClip } from "@krazitv/media";
import type { ExpressionBuilder, Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import type { MemberAirability } from "../contracts.js";
import { findChannelsUsingCollection } from "./channels-using-collection.js";

const TYPES_OF_CLIP = CLIP_TYPES.filter(isClip);

/**
 * True for a collection's member that programming passes over: a clip that an
 * automatic collection picked up by itself. One the owner put in a manual
 * collection airs as a program. Every read of a collection as programming takes
 * this rule from here, over `media_items` joined to its `media_collections`.
 * Membership itself never changes with it, so a channel's bucket can use the
 * clips of the same automatic collection.
 */
export function isPassedOver(
  eb: ExpressionBuilder<DatabaseSchema, "media_items" | "media_collections">,
) {
  return eb.and([
    eb("media_collections.maintenance_mode", "=", "automatic"),
    eb("media_items.effective_clip_type", "in", TYPES_OF_CLIP),
  ]);
}

/** Whether a collection holds a member programming passes over while it stays automatic. */
export async function holdsPassedOverMember(
  executor: Kysely<DatabaseSchema>,
  mediaCollectionId: string,
): Promise<boolean> {
  const member = await selectMemberMedia(executor, mediaCollectionId)
    .select("media_items.id")
    .where(isPassedOver)
    .limit(1)
    .executeTakeFirst();
  return member !== undefined;
}

/**
 * Reads what decides whether each member of a collection can air, without the
 * ordering facts scheduling's own read works out for every one.
 */
export async function readMemberAirability(
  executor: Kysely<DatabaseSchema>,
  mediaCollectionId: string,
): Promise<MemberAirability[]> {
  const rows = await selectMemberMedia(executor, mediaCollectionId)
    .select(["media_items.id", "media_items.status", "media_items.duration_ms"])
    .select((eb) => isPassedOver(eb).as("is_passed_over"))
    .execute();
  return rows.map((row) => ({
    mediaItemId: row.id,
    status: row.status,
    durationMs: row.duration_ms,
    isPassedOver: Boolean(row.is_passed_over),
  }));
}

// Starts a read of one collection's members joined as `isPassedOver` needs.
function selectMemberMedia(
  executor: Kysely<DatabaseSchema>,
  mediaCollectionId: string,
) {
  return executor
    .selectFrom("media_collection_items")
    .innerJoin(
      "media_items",
      "media_items.id",
      "media_collection_items.media_item_id",
    )
    .innerJoin(
      "media_collections",
      "media_collections.id",
      "media_collection_items.media_collection_id",
    )
    .where("media_collections.id", "=", mediaCollectionId);
}

/**
 * Lists the channels whose programming gains or loses a program when the given
 * files become clips or stop being clips, in ID order: those that play one of
 * the automatic collections holding them.
 */
export async function findChannelsPassingOver(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
  now: number,
): Promise<string[]> {
  if (mediaItemIds.length === 0) return [];
  const collections = await trx
    .selectFrom("media_collections")
    .select("id")
    .where("maintenance_mode", "=", "automatic")
    .where("id", "in", (eb) =>
      eb
        .selectFrom("media_collection_items")
        .select("media_collection_id")
        .where("media_item_id", "in", jsonIdList(mediaItemIds)),
    )
    .execute();
  const channelIds = new Set<string>();
  for (const { id } of collections) {
    for (const channelId of await findChannelsUsingCollection(trx, id, now)) {
      channelIds.add(channelId);
    }
  }
  return [...channelIds].sort();
}
