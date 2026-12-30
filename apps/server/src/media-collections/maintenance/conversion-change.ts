import type { ScheduleInputChange } from "../../schedules/contracts.js";
import type { MediaCollection } from "../contracts.js";
import { findChannelsPlayingCollections } from "../persistence/channels-using-collection.js";
import { toMediaCollections } from "../persistence/collection-rows.js";
import { holdsPassedOverMember } from "../persistence/passed-over-members.js";

/**
 * Builds the schedule input change that turns a collection manual, keeping its
 * members and their order: its criterion, exclusions, and maintenance
 * diagnostics go, so maintenance never reads it again. The members become the
 * owner's choice, so clips programming passed over air from now on, and only a
 * collection holding one regenerates the channels that play it. A bucket takes
 * a file whatever its type and keeps the same members, so one holding the
 * collection changes nothing. Read and written under write authority, so a pass
 * that commits first has already finished with it and one that commits later
 * skips it. Converting a manual collection changes nothing; the value is
 * undefined for an unknown one.
 */
export function conversionChange(
  id: string,
): ScheduleInputChange<MediaCollection | undefined> {
  return async (trx, now) => {
    const gainsPrograms = await holdsPassedOverMember(trx, id);
    const row = await trx
      .updateTable("media_collections")
      .set({
        maintenance_mode: "manual",
        criterion: null,
        maintained_at: null,
        maintenance_error: null,
        maintenance_incomplete: null,
      })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirst();
    if (row === undefined) return { value: undefined, affectedChannelIds: [] };
    await trx
      .deleteFrom("media_collection_exclusions")
      .where("media_collection_id", "=", id)
      .execute();
    const [collection] = await toMediaCollections(trx, [row]);
    return {
      value: collection,
      affectedChannelIds: gainsPrograms
        ? await findChannelsPlayingCollections(trx, [id], now)
        : [],
    };
  };
}
