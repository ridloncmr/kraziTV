import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import {
  sendApiError,
  sendInvalidRequest,
  sendMediaItemNotFound,
  sendMediaRootNotFound,
} from "../../http/api-error.js";
import { idParams } from "../../http/request-schemas.js";
import type { MediaRootRepository } from "../../media-roots/media-root-repository.js";
import type { EveryRootRetryStart, RetryStart } from "../contracts.js";
import type { CatalogScanner } from "../scanner/catalog-scanner.js";
import { toApiScanStatus } from "./api-scan-status.js";

// No body, or one without a kind, asks for a full scan.
const scanBody = z.strictObject({
  kind: z.enum(["scan", "new_files"]).default("scan"),
});

// A retry names one item, the folder holding one item, or the outstanding
// lookups of one root or, without a root, of every root.
const retryBody = z.union([
  z.strictObject({
    scope: z.enum(["item", "folder"]),
    mediaItemId: z.string(),
  }),
  z.strictObject({
    scope: z.literal("outstanding"),
    mediaRootId: z.string().optional(),
  }),
]);

/**
 * Registers the scan job routes: start, read, and cancel one root's scan,
 * and start a lookup retry, which is read and cancelled as its root's scan.
 * Jobs run in the background, so no request's lifetime affects a scan; status
 * mapping lives only here.
 */
export function registerCatalogScanRoutes(
  server: FastifyInstance,
  scanner: CatalogScanner,
  roots: Pick<MediaRootRepository, "findById">,
): void {
  server.post("/media-roots/:id/scan", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = scanBody.safeParse(request.body ?? {});
    if (!body.success) return sendInvalidRequest(reply, body.error);
    return sendScanStart(reply, await scanner.start(id, body.data.kind), {
      details: { mediaRootId: id },
      notFound: () => sendMediaRootNotFound(reply, id),
    });
  });

  server.post("/metadata/lookup-retries", async (request, reply) => {
    const body = retryBody.safeParse(request.body);
    if (!body.success) return sendInvalidRequest(reply, body.error);
    const scope = body.data;
    if (scope.scope === "outstanding") {
      const id = scope.mediaRootId;
      if (id === undefined) {
        const result = await scanner.retryEveryRoot();
        if (result.kind !== "started") return sendServerRefusal(reply, result);
        const { lookupCount, busyRootCount } = result;
        return reply.status(202).send({ lookupCount, busyRootCount });
      }
      const result = await scanner.retry({
        scope: "outstanding",
        mediaRootId: id,
      });
      return sendScanStart(reply, result, {
        details: { mediaRootId: id },
        notFound: () => sendMediaRootNotFound(reply, id),
      });
    }
    const result = await scanner.retry(scope);
    const id = scope.mediaItemId;
    return sendScanStart(reply, result, {
      details: { mediaItemId: id },
      notFound: () => sendMediaItemNotFound(reply, id),
    });
  });

  server.get("/media-roots/:id/scan", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const status = scanner.status(id);
    if (status === undefined) return sendNoScan(reply, id, roots);
    return toApiScanStatus(status);
  });

  server.delete("/media-roots/:id/scan", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const status = scanner.cancel(id);
    if (status === undefined) return sendNoScan(reply, id, roots);
    return reply.status(202).send(toApiScanStatus(status));
  });
}

/**
 * Maps each start outcome of a scan or retry to its HTTP status and
 * structured error code. `details` names the media root or item the request
 * addressed, and `notFound` answers for it.
 */
function sendScanStart(
  reply: FastifyReply,
  result: RetryStart,
  {
    details,
    notFound,
  }: { details: Record<string, string>; notFound: () => FastifyReply },
): FastifyReply {
  switch (result.kind) {
    case "started":
      return reply.status(202).send(toApiScanStatus(result.status));
    case "root_not_found":
    case "item_not_found":
      return notFound();
    case "root_disabled":
      return sendApiError(
        reply,
        409,
        "media_root_disabled",
        "The media root is disabled; enable it before scanning",
        details,
      );
    case "scan_in_progress":
      return sendApiError(
        reply,
        409,
        "scan_in_progress",
        "The media root is already being scanned",
        details,
      );
    default:
      return sendServerRefusal(reply, result);
  }
}

/**
 * Maps the refusals that concern the whole server rather than one root or
 * item, which a retry of every root shares with every other start.
 */
function sendServerRefusal(
  reply: FastifyReply,
  refusal: Exclude<EveryRootRetryStart, { kind: "started" }>,
): FastifyReply {
  switch (refusal.kind) {
    case "tmdb_key_missing":
      return sendApiError(
        reply,
        409,
        "tmdb_key_required",
        "Set up TMDB in Account Settings first.",
      );
    case "shutting_down":
      return sendApiError(
        reply,
        503,
        "scan_cancelled",
        "The server is shutting down; the scan did not start",
      );
  }
}

/**
 * Answers a read or cancel when the scanner holds no job: the root is looked
 * up only now, so a held job is returned even after its root was removed.
 */
async function sendNoScan(
  reply: FastifyReply,
  id: string,
  roots: Pick<MediaRootRepository, "findById">,
): Promise<FastifyReply> {
  if ((await roots.findById(id)) === undefined) {
    return sendMediaRootNotFound(reply, id);
  }
  return sendApiError(
    reply,
    404,
    "scan_not_found",
    "The media root has not been scanned since the server started",
    { mediaRootId: id },
  );
}
