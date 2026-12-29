import type { FastifyInstance } from "fastify";
import {
  type ClipType,
  currentPathPlatform,
  listMediaFolders,
  MediaDiscoveryError,
  normalizeMediaPath,
} from "@krazitv/media";
import { z } from "zod";

import {
  sendApiError,
  sendInvalidRequest,
  sendMediaRootNotFound,
} from "../http/api-error.js";
import { toApiTimestamp, toApiTimestampOrNull } from "../http/api-timestamp.js";
import { idParams } from "../http/request-schemas.js";
import type { BreakScanService } from "../break-scan/break-scan-service.js";
import type { ApiScanStatus } from "../catalog-scan/contracts.js";
import type { RemovedPathReclaim } from "../catalog-removal/contracts.js";
import type { RootMatchCounts } from "../media-items/contracts.js";
import type { WaitingFiles } from "../quick-look/contracts.js";
import type { MediaRoot } from "./contracts.js";
import type { MediaRootRepository } from "./media-root-repository.js";

const createBody = z.strictObject({
  path: z.string(),
  enabled: z.boolean().optional(),
});

const updateBody = z.strictObject({
  enabled: z.boolean(),
});

// What a root without cataloged items reports.
const NO_ITEMS: RootMatchCounts = {
  items: 0,
  shows: 0,
  matched: 0,
  needsChoice: 0,
  notLookedUp: 0,
  failedLookups: 0,
};

const foldersQuery = z.strictObject({
  path: z.string().optional(),
});

/**
 * Registers media-root HTTP routes; validation and status mapping live only
 * here. `scanStatus` answers each listed root's current or latest scan job,
 * so this domain carries scan status without knowing how scans run.
 * `matchCounts` answers every root's match counts in one read, so the list
 * shows them without this domain reading items.
 * `clipTypes` answers what each root is for, which the root list shows and
 * the owner can set before the root holds a file to list.
 * `waitingFiles` answers what waits for a scan on every root that a quick look
 * or a scan has answered for.
 * `reclaimRemovedPath` frees a path a removed root still holds, so this
 * domain can re-add one without knowing how removal and purge work.
 * `breakScans` is told when a root is turned on or off, which decides whether
 * its files are checked for breaks unasked.
 */
export function registerMediaRootRoutes(
  server: FastifyInstance,
  mediaRoots: MediaRootRepository,
  scanStatus: (rootId: string) => ApiScanStatus | null,
  matchCounts: () => Promise<ReadonlyMap<string, RootMatchCounts>>,
  clipTypes: () => Promise<ReadonlyMap<string, ClipType>>,
  waitingFiles: () => Promise<ReadonlyMap<string, WaitingFiles>>,
  reclaimRemovedPath: (pathKey: string) => Promise<RemovedPathReclaim>,
  breakScans: Pick<BreakScanService, "lookAgain">,
): void {
  const platform = currentPathPlatform();

  server.get("/media-roots", async () => {
    const [roots, counts, types] = await Promise.all([
      mediaRoots.list(),
      matchCounts(),
      clipTypes(),
    ]);
    // Read before the waiting files, whose read waits: a scan that completes in
    // between still reads as running, so the caller asks again. The other way
    // round, a completed scan could stand beside the files it cleared.
    const scans = roots.map((root) => scanStatus(root.id));
    const waiting = await waitingFiles();
    return roots.map((root, index) => ({
      ...toApiMediaRoot(root),
      scan: scans[index] ?? null,
      matchCounts: counts.get(root.id) ?? NO_ITEMS,
      // Absent only for a root added since the types were read.
      clipType: types.get(root.id) ?? "show",
      newFiles: toApiNewFiles(waiting.get(root.id)),
    }));
  });

  // Lists server folders for the root picker. The auth gate admits only the
  // signed-in account, which may browse any folder, so browsing is not restricted.
  server.get("/media-roots/folders", async (request, reply) => {
    const query = foldersQuery.safeParse(request.query);
    if (!query.success) {
      return sendInvalidRequest(reply, query.error);
    }

    try {
      return await listMediaFolders(query.data.path);
    } catch (error) {
      if (!(error instanceof MediaDiscoveryError)) {
        throw error;
      }
      if (error.code === "invalid_root_path") {
        return sendApiError(
          reply,
          400,
          "invalid_request",
          "path must be a fully qualified absolute path",
          { fields: [{ path: "path", code: "custom" }] },
        );
      }
      if (error.code === "traversal_failed") {
        return sendApiError(reply, 403, "folder_unreadable", error.message);
      }
      // The silent drive may be another one, whose calls hold every place.
      if (error.code === "no_answer") {
        return sendApiError(
          reply,
          503,
          "folder_no_answer",
          "The drive did not answer in time. Check that your network and external drives are connected, then try again.",
        );
      }
      return sendApiError(reply, 404, "folder_not_found", error.message);
    }
  });

  server.post("/media-roots", async (request, reply) => {
    const body = createBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }

    const rootPath = normalizeMediaPath(body.data.path, platform);
    if (rootPath === undefined) {
      return sendApiError(
        reply,
        400,
        "invalid_request",
        "path must be a fully qualified absolute path",
        { fields: [{ path: "path", code: "custom" }] },
      );
    }

    const enabled = body.data.enabled ?? true;
    let result = await mediaRoots.create(rootPath, enabled);
    // A removed root waiting for purge still holds its path; free it and retry once.
    if (result.kind === "duplicate") {
      const reclaim = await reclaimRemovedPath(rootPath.pathKey);
      if (reclaim.kind === "removal_pending") {
        return sendApiError(
          reply,
          409,
          "media_root_removal_pending",
          `A removed media root at ${rootPath.path} still airs until ${toApiTimestamp(reclaim.airingUntil)}; add it again after that`,
          { airingUntil: toApiTimestamp(reclaim.airingUntil) },
        );
      }
      if (reclaim.kind === "reclaimed") {
        result = await mediaRoots.create(rootPath, enabled);
      }
    }
    if (result.kind === "duplicate") {
      return sendApiError(
        reply,
        409,
        "media_root_duplicate",
        `A media root already exists for ${rootPath.path}`,
      );
    }

    return reply.status(201).send(toApiMediaRoot(result.root));
  });

  server.patch("/media-roots/:id", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    if (isObjectWithKey(request.body, "path")) {
      return sendApiError(
        reply,
        400,
        "media_root_path_immutable",
        "A media root path cannot change; create a new media root instead",
      );
    }

    const body = updateBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }

    const root = await mediaRoots.setEnabled(id, body.data.enabled);
    if (root === undefined) {
      return sendMediaRootNotFound(reply, id);
    }
    // Nothing else may happen for hours that would have its files noticed.
    breakScans.lookAgain();

    return toApiMediaRoot(root);
  });
}

// Detects a path change before generic validation so the client gets a specific code.
function isObjectWithKey(value: unknown, key: string): boolean {
  return typeof value === "object" && value !== null && key in value;
}

// Converts internal epoch milliseconds to the ISO 8601 strings the API promises.
function toApiMediaRoot(root: MediaRoot) {
  return {
    id: root.id,
    path: root.path,
    enabled: root.enabled,
    createdAt: toApiTimestamp(root.createdAt),
    updatedAt: toApiTimestamp(root.updatedAt),
    lastScannedAt: toApiTimestampOrNull(root.lastScannedAt),
  };
}

// Null says no look or scan has answered for the root, or none since the
// daily look was turned off.
function toApiNewFiles(waiting: WaitingFiles | undefined) {
  if (waiting === undefined) return null;
  return { ...waiting, lookedAt: toApiTimestamp(waiting.lookedAt) };
}
