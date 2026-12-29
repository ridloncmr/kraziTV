import type { FastifyInstance } from "fastify";
import { z } from "zod";

import {
  sendApiError,
  sendInvalidRequest,
  sendMediaItemNotFound,
  sendMediaItemUnavailable,
} from "../../http/api-error.js";
import { toApiTimestampOrNull } from "../../http/api-timestamp.js";
import { idParams } from "../../http/request-schemas.js";
import type { BreakScanService } from "../break-scan-service.js";
import type { ItemBreaks } from "../contracts.js";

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

/**
 * Registers the routes that read one item's breaks, edit them, and ask for a
 * check of it, whether its first, another, or one more after it failed for good.
 * A check runs in the background, so its caller reads the breaks again until
 * `request` is null. A pause holds up every check but those asked for one file
 * at a time.
 */
export function registerBreakScanRoutes(
  server: FastifyInstance,
  breakScans: Pick<
    BreakScanService,
    "read" | "request" | "checkNext" | "pause" | "resume" | "edit"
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

/** Gives instants of the day as the API does; those inside the file stay milliseconds. */
function toApiItemBreaks({ finishedAt, ...breaks }: ItemBreaks) {
  return { ...breaks, finishedAt: toApiTimestampOrNull(finishedAt) };
}
