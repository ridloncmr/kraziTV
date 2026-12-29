import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import {
  sendApiError,
  sendFolderNotFound,
  sendInvalidRequest,
  sendMediaItemNotFound,
  sendMediaItemUnavailable,
  sendMediaRootNotFound,
  sendUnknownMediaItems,
} from "../../http/api-error.js";
import { toApiTimestampOrNull } from "../../http/api-timestamp.js";
import { idParams, uniqueMediaItemIds } from "../../http/request-schemas.js";
import { sendCollectionNotFound } from "../../media-collections/routes/collection-replies.js";
import type { BreakScanService } from "../break-scan-service.js";
import type { AskedFilesRefusal, ItemBreaks } from "../contracts.js";
import { failureKindOf } from "../file-check/failure-reasons.js";

/** An instant inside a file, in whole milliseconds from its start. */
const instantField = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const editBody = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("add"), instantMs: instantField }),
  z.strictObject({
    kind: z.literal("move"),
    fromMs: instantField,
    toMs: instantField,
  }),
  z.strictObject({ kind: z.literal("remove"), instantMs: instantField }),
  z.strictObject({ kind: z.literal("keep_whole"), keepWhole: z.boolean() }),
  z.strictObject({ kind: z.literal("undo_all") }),
]);

/** Whether to check files whose own chapter marks are enough too. */
const includesChapterMarks = z.boolean().default(false);

// Both routes for many files take the same body; the preview answers for either
// value of the flag. Files picked one by one are checked whatever their marks, so
// they have none.
const manyFilesBody = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("items"),
    mediaItemIds: uniqueMediaItemIds.min(1, "mediaItemIds must not be empty"),
  }),
  z.strictObject({
    kind: z.literal("media_root"),
    mediaRootId: z.string(),
    includesChapterMarks,
  }),
  z.strictObject({
    kind: z.literal("folder"),
    folderRootId: z.string(),
    folderPath: z.string(),
    includesChapterMarks,
  }),
  z.strictObject({
    kind: z.literal("collection"),
    mediaCollectionId: z.string(),
    includesChapterMarks,
  }),
  z.strictObject({ kind: z.literal("library"), includesChapterMarks }),
]);

/**
 * Registers the routes that read one item's breaks, edit them, and ask for a
 * check of it, whether its first, another, or one more after it failed for good,
 * or of many files at once.
 * A check runs in the background, so its caller reads the breaks again until
 * `request` is null. A pause holds up every check but those asked for one file
 * at a time.
 */
export function registerBreakScanRoutes(
  server: FastifyInstance,
  breakScans: Pick<
    BreakScanService,
    | "read"
    | "request"
    | "requestMany"
    | "countAsked"
    | "checkNext"
    | "pause"
    | "resume"
    | "edit"
  >,
): void {
  server.get("/media-items/:id/breaks", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const breaks = await breakScans.read(id);
    return breaks === undefined
      ? sendMediaItemNotFound(reply, id)
      : toApiItemBreaks(breaks);
  });

  server.post("/media-items/:id/breaks/check", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    switch (await breakScans.request(id)) {
      case "requested":
        return reply.status(202).send();
      case "not_found":
        return sendMediaItemNotFound(reply, id);
      case "unavailable":
        return sendMediaItemUnavailable(reply, id);
      case "not_a_show":
        return sendNotAShow(reply, id);
    }
  });

  server.post("/media-items/:id/breaks/check-next", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    switch (await breakScans.checkNext(id)) {
      case "requested":
        return reply.status(202).send();
      case "not_found":
        return sendMediaItemNotFound(reply, id);
      case "unavailable":
        return sendMediaItemUnavailable(reply, id);
      case "not_a_show":
        return sendNotAShow(reply, id);
      case "not_waiting":
        return sendApiError(
          reply,
          409,
          "break_check_not_waiting",
          "This file is not waiting to be checked for breaks",
          { mediaItemId: id },
        );
    }
  });

  server.post("/break-scan/requests", async (request, reply) => {
    const body = manyFilesBody.safeParse(request.body);
    if (!body.success) return sendInvalidRequest(reply, body.error);
    const files = body.data;
    const asked = await breakScans.requestMany(
      files,
      files.kind !== "items" && files.includesChapterMarks,
    );
    return typeof asked === "number"
      ? reply.status(202).send({ fileCount: asked })
      : sendRefusal(reply, asked);
  });

  server.post("/break-scan/requests/preview", async (request, reply) => {
    const body = manyFilesBody.safeParse(request.body);
    if (!body.success) return sendInvalidRequest(reply, body.error);
    const count = await breakScans.countAsked(body.data);
    return "kind" in count ? sendRefusal(reply, count) : count;
  });

  server.post("/break-scan/pause", async (_request, reply) => {
    await breakScans.pause();
    return reply.status(204).send();
  });

  server.post("/break-scan/resume", async (_request, reply) => {
    await breakScans.resume();
    return reply.status(204).send();
  });

  // Answers with the breaks as edited, so the caller need not read them again.
  server.post("/media-items/:id/breaks/edits", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = editBody.safeParse(request.body);
    if (!body.success) return sendInvalidRequest(reply, body.error);
    const result = await breakScans.edit(id, body.data);
    switch (result.kind) {
      case "edited": {
        const breaks = await breakScans.read(id);
        // Removed from the catalog since the edit.
        if (breaks === undefined) return sendMediaItemNotFound(reply, id);
        return toApiItemBreaks(breaks);
      }
      case "not_found":
        return sendMediaItemNotFound(reply, id);
      case "unavailable":
        return sendMediaItemUnavailable(reply, id);
      case "past_end":
        return sendApiError(
          reply,
          400,
          "break_point_past_end",
          "A break cannot be past the end of the file",
          { mediaItemId: id, durationMs: result.durationMs },
        );
    }
  });
}

/** Refuses a check of a clip or an infomercial, which nothing airs inside of. */
function sendNotAShow(reply: FastifyReply, mediaItemId: string): FastifyReply {
  return sendApiError(
    reply,
    409,
    "media_item_not_show",
    "Only shows and movies are checked for breaks",
    { mediaItemId },
  );
}

/** Names what the owner asked to have checked that does not exist. */
function sendRefusal(
  reply: FastifyReply,
  refusal: AskedFilesRefusal,
): FastifyReply {
  switch (refusal.kind) {
    case "unknown_media_items":
      return sendUnknownMediaItems(reply, refusal.mediaItemIds);
    case "media_root_not_found":
      return sendMediaRootNotFound(reply, refusal.mediaRootId);
    case "folder_not_found":
      return sendFolderNotFound(reply, refusal);
    case "collection_not_found":
      return sendCollectionNotFound(reply, refusal.mediaCollectionId);
  }
}

/**
 * Gives instants of the day as the API does, while those inside the file stay
 * milliseconds, and names the kind of failure so a screen can word it itself.
 */
function toApiItemBreaks({ finishedAt, ...breaks }: ItemBreaks) {
  return {
    ...breaks,
    finishedAt: toApiTimestampOrNull(finishedAt),
    failureKind: failureKindOf(breaks.failureReason),
  };
}
