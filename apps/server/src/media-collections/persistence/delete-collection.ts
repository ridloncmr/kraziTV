import { removeFromBuckets } from "../../channel-buckets/persistence/remove-from-buckets.js";
import {
  deleteEndedReservations,
  listBlockingReservations,
} from "../../reservations/persistence/reservation-rows.js";
import type { ScheduleInputChange } from "../../schedules/contracts.js";
import type { DeleteMediaCollectionResult } from "../contracts.js";
import { findChannelsPlayingCollections } from "./channels-using-collection.js";
import { collectionExists } from "./collection-rows.js";

/**
 * Builds the schedule input change that deletes a collection no assignment or
 * unended reservation plays. Its membership and the ended reservations that
 * played it go with it, and its media items remain. A bucket never stands in
 * the way: the collection leaves every bucket holding it, and those channels
 * regenerate. The check runs under the delete's own write authority, so no
 * assignment can be committed in between.
 */
export function deletionChange(
  id: string,
): ScheduleInputChange<DeleteMediaCollectionResult> {
  return async (trx, now) => {
    if (!(await collectionExists(trx, id))) {
      return { value: { kind: "not_found" }, affectedChannelIds: [] };
    }
    const channelIds = await findChannelsPlayingCollections(trx, [id], now);
    if (channelIds.length > 0) {
      const reservations = await listBlockingReservations(
        trx,
        { mediaCollectionId: id },
        now,
      );
      return {
        value: { kind: "in_use", channelIds, reservations },
        affectedChannelIds: [],
      };
    }
    const affectedChannelIds = await removeFromBuckets(
      trx,
      { mediaCollectionId: id },
      now,
    );
    await deleteEndedReservations(trx, { mediaCollectionId: id }, now);
    await trx.deleteFrom("media_collections").where("id", "=", id).execute();
    return { value: { kind: "deleted" }, affectedChannelIds };
  };
}
