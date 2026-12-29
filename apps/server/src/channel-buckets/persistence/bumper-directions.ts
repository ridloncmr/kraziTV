import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { BumperClip } from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import { findUnknownMediaItemIds } from "../../media-items/persistence/media-item-repository.js";
import type { ScheduleInputChange } from "../../schedules/contracts.js";

type BumperDirectionsResult =
  | { kind: "saved"; changedItemCount: number }
  | { kind: "media_items_not_found"; mediaItemIds: string[] };

/**
 * Builds the change that says which way every listed clip faces, or either for
 * null; its value counts the clips that changed. Writes nothing when any ID is
 * unknown. The direction is the clip's own, so every channel with a changed
 * clip among its bumpers regenerates.
 */
export function bumperDirectionChange(
  mediaItemIds: readonly string[],
  direction: BumperClip["direction"],
): ScheduleInputChange<BumperDirectionsResult> {
  return async (trx) => {
    const unknown = await findUnknownMediaItemIds(trx, mediaItemIds);
    if (unknown.length > 0) {
      return {
        value: { kind: "media_items_not_found", mediaItemIds: unknown },
        affectedChannelIds: [],
      };
    }
    const changedIds: string[] = [];
    for (const chunk of parameterChunks(mediaItemIds)) {
      // Streams keep writing while a list of thousands is saved.
      await yieldToEventLoop();
      const changed = await trx
        .updateTable("media_items")
        .set({ bumper_direction: direction })
        .where("id", "in", jsonIdList(chunk))
        .where("bumper_direction", "is distinct from", direction)
        .returning("id")
        .execute();
      changedIds.push(...changed.map(({ id }) => id));
    }
    return {
      value: { kind: "saved", changedItemCount: changedIds.length },
      affectedChannelIds: await findChannelsWithBumpers(trx, changedIds),
    };
  };
}

/** Lists the channels whose Bumpers bucket holds any of the files, by itself or in a collection, in ID order. */
async function findChannelsWithBumpers(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
): Promise<string[]> {
  const rows = await trx
    .selectFrom("channel_bucket_members")
    .select("channel_id")
    .distinct()
    .where("bucket", "=", "bumper")
    .where((eb) =>
      eb.or([
        eb("media_item_id", "in", jsonIdList(mediaItemIds)),
        eb(
          "media_collection_id",
          "in",
          eb
            .selectFrom("media_collection_items")
            .select("media_collection_items.media_collection_id")
            .where(
              "media_collection_items.media_item_id",
              "in",
              jsonIdList(mediaItemIds),
            ),
        ),
      ]),
    )
    .orderBy("channel_id")
    .execute();
  return rows.map(({ channel_id }) => channel_id);
}
