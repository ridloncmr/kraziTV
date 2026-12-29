import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { sendInvalidRequest } from "../../http/api-error.js";
import {
  toApiTimestamp,
  toApiTimestampOrNull,
} from "../../http/api-timestamp.js";
import { pageQuery } from "../../http/request-schemas.js";
import { toApiMediaItem } from "../../media-items/routes/api-media-item.js";
import { failureKindOf } from "../file-check/failure-reasons.js";
import type { BreakScanOverview } from "../overview/break-scan-overview.js";
import type { ListedFile } from "../overview/contracts.js";

const listQuery = z
  .strictObject({
    list: z.enum(["checking", "up_next", "checked", "failed"]),
    filter: z
      .enum(["has_breaks", "none_found", "uses_chapter_marks", "edited"])
      .optional(),
    q: z.string().trim().default(""),
    ...pageQuery,
  })
  .refine(({ list, filter }) => filter === undefined || list === "checked", {
    message: "filter applies only to the checked files",
    path: ["filter"],
  });

/**
 * Registers what Break Finder reads: how the work as a whole is going, and one
 * page of any of its lists. Both are made to be read every second.
 */
export function registerBreakOverviewRoutes(
  server: FastifyInstance,
  overview: Pick<BreakScanOverview, "status" | "list">,
): void {
  server.get("/break-scan", async () => {
    const { counts, lastFinishedAt, ...status } = await overview.status();
    return {
      ...status,
      counts: {
        checking: counts.checking,
        upNext: counts.up_next,
        checked: counts.checked,
        failed: counts.failed,
      },
      lastFinishedAt: toApiTimestampOrNull(lastFinishedAt),
    };
  });

  server.get("/break-scan/files", async (request, reply) => {
    const query = listQuery.safeParse(request.query);
    if (!query.success) return sendInvalidRequest(reply, query.error);
    const { q, ...page } = query.data;
    const { files, total } = await overview.list({ ...page, search: q });
    return { items: files.map(toApiListedFile), total };
  });
}

/** Names what a row shows, so nothing else the overview keeps reaches the API. */
function toApiListedFile(file: ListedFile) {
  const { nextAiring } = file;
  return {
    mediaItem: toApiMediaItem(file.item),
    breakCount: file.trustedCount,
    usesChapterMarks: file.usesChapterMarks,
    isChecked: file.isChecked,
    isRequested: file.isRequested,
    noBreaks: file.noBreaks,
    isEdited: file.isEdited,
    isFileChanged: file.isFileChanged,
    finishedAt: toApiTimestampOrNull(file.finishedAt),
    failureKind: failureKindOf(file.failureReason),
    failureReason: file.failureReason,
    runningMs: file.runningMs,
    nextAiring: nextAiring && {
      startsAt: toApiTimestamp(nextAiring.startsAt),
      channel: nextAiring.channel,
    },
  };
}
