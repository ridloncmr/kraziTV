import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import {
  sendApiError,
  sendInvalidRequest,
  sendMediaItemNotFound,
} from "../http/api-error.js";
import { idParams } from "../http/request-schemas.js";
import { sendCollectionNotFound } from "../media-collections/routes/collection-replies.js";
import type { MediaItemRepository } from "../media-items/persistence/media-item-repository.js";
import { toApiMediaItem } from "../media-items/routes/api-media-item.js";
import type { SourceHints, SourceHintTarget } from "./contracts.js";
import type { SourceHintRepository } from "./source-hint-repository.js";

// Every hint is required, since a save replaces them all; null or false is
// how the owner clears one.
const hintsBody = z.strictObject({
  interlaced: z.boolean().nullable(),
  shape: z.enum(["4:3", "16:9"]).nullable(),
  playSafe: z.boolean(),
}) satisfies z.ZodType<SourceHints>;

const batchBody = z.strictObject({
  hints: hintsBody,
  target: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("series"),
      tmdbId: z.number().int().positive(),
    }),
    z.strictObject({
      kind: z.literal("collection"),
      mediaCollectionId: z.string(),
    }),
  ]) satisfies z.ZodType<SourceHintTarget>,
});

/**
 * Registers the routes that save source hints and list what else a save can
 * reach. Validation and status mapping live only here. A save changes nothing
 * on the air: an item keeps the hints it started with.
 */
export function registerSourceHintRoutes(
  server: FastifyInstance,
  sourceHints: SourceHintRepository,
  mediaItems: MediaItemRepository,
): void {
  // Answers with the item as now shown, so the details view needs no second read.
  server.put("/media-items/:id/source-hints", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = hintsBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }
    const saved = await sourceHints.save(id, body.data);
    // A removal committed since the save makes the item gone.
    const item = saved ? await mediaItems.findById(id) : undefined;
    return item === undefined
      ? sendMediaItemNotFound(reply, id)
      : toApiMediaItem(item);
  });

  server.get("/media-items/:id/source-hint-targets", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    return (
      (await sourceHints.listTargets(id)) ?? sendMediaItemNotFound(reply, id)
    );
  });

  server.post("/media-items/source-hints/batch", async (request, reply) => {
    const body = batchBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }
    const { hints, target } = body.data;
    const itemCount = await sourceHints.saveToTarget(target, hints);
    return itemCount === undefined
      ? sendTargetNotFound(reply, target)
      : { itemCount };
  });
}

/** Names the missing series or collection, so the client can say which choice is gone. */
function sendTargetNotFound(
  reply: FastifyReply,
  target: SourceHintTarget,
): FastifyReply {
  return target.kind === "collection"
    ? sendCollectionNotFound(reply, target.mediaCollectionId)
    : sendApiError(
        reply,
        404,
        "series_not_found",
        "No cataloged episode is matched to this series",
        { tmdbId: target.tmdbId },
      );
}
