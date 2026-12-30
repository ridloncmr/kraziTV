import type { FastifyInstance } from "fastify";
import { z } from "zod";

import {
  sendChannelNotFound,
  sendInvalidRequest,
  sendUnknownMediaItems,
} from "../../http/api-error.js";
import {
  idParams,
  pageQuery,
  uniqueMediaItemIds,
} from "../../http/request-schemas.js";
import type { MediaItemRepository } from "../../media-items/persistence/media-item-repository.js";
import { toApiMediaItem } from "../../media-items/routes/api-media-item.js";
import type { ScheduleService } from "../../schedules/schedule-service.js";
import type { BucketRepository } from "../persistence/bucket-repository.js";
import { bumperDirectionChange } from "../persistence/bumper-directions.js";

const listQuery = z.strictObject(pageQuery);

const batchBody = z.strictObject({
  mediaItemIds: uniqueMediaItemIds.min(1, "mediaItemIds must not be empty"),
  // Null is Either.
  bumperDirection: z.enum(["out", "in"]).nullable(),
});

/**
 * Registers the routes that list a channel's bumpers and say which way they
 * face. Validation and status mapping live only here.
 */
export function registerBumperRoutes(
  server: FastifyInstance,
  buckets: BucketRepository,
  mediaItems: MediaItemRepository,
  schedules: ScheduleService,
): void {
  // Only the clips the bucket can air, so `total` is the bucket's `clipCount`.
  server.get("/channels/:id/buckets/bumper/clips", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const query = listQuery.safeParse(request.query);
    if (!query.success) {
      return sendInvalidRequest(reply, query.error);
    }
    const { limit, offset } = query.data;
    const resolved = await buckets.readForChannel(id, ["bumper"]);
    if (resolved === undefined) return sendChannelNotFound(reply, id);
    const clips = resolved.flatMap((bucket) => bucket.clips);
    const pageIds = clips
      .slice(offset, offset + limit)
      .map(({ mediaItemId }) => mediaItemId);
    const items = await mediaItems.listByIds(pageIds);
    return {
      // One removed since the bucket was read is left out.
      items: pageIds.flatMap((itemId) => {
        const item = items.get(itemId);
        return item === undefined ? [] : [toApiMediaItem(item)];
      }),
      total: clips.length,
    };
  });

  // Answers with how many clips changed, once the channels that hold them have
  // regenerated.
  server.post(
    "/media-items/bumper-directions/batch",
    async (request, reply) => {
      const body = batchBody.safeParse(request.body);
      if (!body.success) {
        return sendInvalidRequest(reply, body.error);
      }
      const { mediaItemIds, bumperDirection } = body.data;
      const result = await schedules.applyInputChange(
        request.log,
        "bumper_directions_changed",
        bumperDirectionChange(mediaItemIds, bumperDirection),
      );
      return result.kind === "saved"
        ? { changedItemCount: result.changedItemCount }
        : sendUnknownMediaItems(reply, result.mediaItemIds);
    },
  );
}
