import { CLIP_TYPES } from "@krazitv/media";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import {
  sendFolderNotFound,
  sendInvalidRequest,
  sendMediaRootNotFound,
  sendUnknownMediaItems,
} from "../../http/api-error.js";
import type { BreakScanService } from "../../break-scan/break-scan-service.js";
import { uniqueMediaItemIds } from "../../http/request-schemas.js";
import type { ScheduleService } from "../../schedules/schedule-service.js";
import type { ClipTypeRepository } from "../persistence/clip-type-repository.js";

const folderBody = z.strictObject({
  mediaRootId: z.string(),
  path: z.string(),
  clipType: z.enum(CLIP_TYPES),
});

const batchBody = z.strictObject({
  mediaItemIds: uniqueMediaItemIds.min(1, "mediaItemIds must not be empty"),
  // Null is Same as folder.
  clipType: z.enum(CLIP_TYPES).nullable(),
});

/**
 * Registers the routes that say what a folder or a list of files is for.
 * Validation and status mapping live only here. Both answer with how many
 * files the write gave another type, once the channels whose programming it
 * changes have regenerated. `breakScans` is told, since only shows are checked
 * for breaks.
 */
export function registerClipTypeRoutes(
  server: FastifyInstance,
  clipTypes: ClipTypeRepository,
  schedules: ScheduleService,
  breakScans: Pick<BreakScanService, "lookAgain">,
): void {
  server.put("/media-items/folder/clip-type", async (request, reply) => {
    const body = folderBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }
    const { mediaRootId, path, clipType } = body.data;
    const result = await schedules.applyInputChange(
      request.log,
      "clip_types_changed",
      clipTypes.folderTypeChange({ mediaRootId, path }, clipType),
    );
    switch (result.kind) {
      case "root_not_found":
        return sendMediaRootNotFound(reply, mediaRootId);
      case "folder_not_found":
        return sendFolderNotFound(reply, { mediaRootId, path });
      case "saved":
        breakScans.lookAgain();
        return { changedItemCount: result.changedItemCount };
    }
  });

  server.post("/media-items/clip-types/batch", async (request, reply) => {
    const body = batchBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }
    const { mediaItemIds, clipType } = body.data;
    const result = await schedules.applyInputChange(
      request.log,
      "clip_types_changed",
      clipTypes.ownTypesChange(mediaItemIds, clipType),
    );
    if (result.kind !== "saved") {
      return sendUnknownMediaItems(reply, result.mediaItemIds);
    }
    breakScans.lookAgain();
    return { changedItemCount: result.changedItemCount };
  });
}
