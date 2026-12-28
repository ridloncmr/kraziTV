import type { BreakPreviewer } from "@krazitv/media";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import {
  sendApiError,
  sendInvalidRequest,
  sendMediaItemNotFound,
  sendMediaItemUnavailable,
} from "../../http/api-error.js";
import { idParams } from "../../http/request-schemas.js";
import type { MediaItemRepository } from "../../media-items/persistence/media-item-repository.js";

/** How much plays on each side of a break, enough to judge the cut by. */
const BREAK_SIDE_MS = 5_000;
/** A whole clip is made before it is sent, so a longer one would keep its viewer waiting. */
const MAX_CLIP_MS = 30_000;

/** An instant inside a file of this length, from a query string. */
const instantIn = (durationMs: number) =>
  z.coerce
    .number()
    .int()
    .min(0)
    .max(durationMs - 1);

const frameQuery = (durationMs: number) =>
  z.strictObject({ atMs: instantIn(durationMs) });

/**
 * Either any stretch, or the seconds around a break. The show leaves and
 * returns at the same instant, so those are one stretch as well.
 */
const clipQuery = (durationMs: number) =>
  z.union([
    z
      .strictObject({
        fromMs: instantIn(durationMs),
        lengthMs: z.coerce.number().int().min(1_000).max(MAX_CLIP_MS),
      })
      .transform(({ fromMs, lengthMs }) => ({
        startMs: fromMs,
        endMs: fromMs + lengthMs,
      })),
    z
      .strictObject({ acrossMs: instantIn(durationMs) })
      .transform(({ acrossMs }) => ({
        startMs: Math.max(0, acrossMs - BREAK_SIDE_MS),
        endMs: acrossMs + BREAK_SIDE_MS,
      })),
  ]);

/**
 * Registers the routes that show a cataloged file around a break: a still
 * JPEG frame, and a short MP4 a browser plays. Each is made while its caller
 * waits and kept nowhere.
 */
export function registerBreakPreviewRoutes(
  server: FastifyInstance,
  previewer: Pick<BreakPreviewer, "frame" | "clip">,
  mediaItems: Pick<MediaItemRepository, "findById">,
): void {
  server.get("/media-items/:id/break-previews/frame", (request, reply) =>
    sendPreview(request, reply, mediaItems, {
      type: "image/jpeg",
      query: frameQuery,
      make: (path, { atMs }, signal) => previewer.frame(path, atMs, signal),
    }),
  );

  server.get("/media-items/:id/break-previews/clip", (request, reply) =>
    sendPreview(request, reply, mediaItems, {
      type: "video/mp4",
      query: clipQuery,
      make: (path, stretch, signal) => previewer.clip(path, stretch, signal),
    }),
  );
}

/** One kind of preview: what it is asked for with, and how it is made. */
interface PreviewKind<Query> {
  type: string;
  query: (durationMs: number) => z.ZodType<Query>;
  make: (
    path: string,
    query: Query,
    signal: AbortSignal,
  ) => Promise<Buffer | undefined>;
}

/**
 * Finds the file, makes one preview of it, and sends that whole, so a failure
 * is still an error answer. A caller who leaves first stops the work.
 */
async function sendPreview<Query>(
  request: FastifyRequest,
  reply: FastifyReply,
  mediaItems: Pick<MediaItemRepository, "findById">,
  { type, query, make }: PreviewKind<Query>,
): Promise<FastifyReply> {
  // Listening before the first wait, so no departure is missed. The response
  // also closes once it is sent, when there is nothing left to stop.
  const abandoned = new AbortController();
  reply.raw.once("close", () => abandoned.abort());

  const { id } = idParams.parse(request.params);
  const item = await mediaItems.findById(id);
  if (item === undefined) return sendMediaItemNotFound(reply, id);
  if (item.status !== "available" || item.durationMs === null) {
    return sendMediaItemUnavailable(reply, id);
  }
  const asked = query(item.durationMs).safeParse(request.query);
  if (!asked.success) return sendInvalidRequest(reply, asked.error);

  let preview: Buffer | undefined;
  try {
    preview = await make(item.path, asked.data, abandoned.signal);
  } catch (err) {
    request.log.warn({ err, mediaItemId: id }, "Making a break preview failed");
    return sendApiError(
      reply,
      500,
      "preview_failed",
      "This part of the file could not be shown",
      { mediaItemId: id },
    );
  }
  return preview === undefined
    ? reply.hijack()
    : reply.type(type).send(preview);
}
