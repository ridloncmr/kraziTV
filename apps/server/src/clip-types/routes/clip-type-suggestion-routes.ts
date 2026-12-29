import type { FastifyInstance } from "fastify";
import { z } from "zod";

import type { BreakScanService } from "../../break-scan/break-scan-service.js";
import { sendInvalidRequest } from "../../http/api-error.js";
import { pageQuery, uniqueMediaItemIds } from "../../http/request-schemas.js";
import type { ScheduleService } from "../../schedules/schedule-service.js";
import type { ClipTypeSuggestionRepository } from "../suggestions/clip-type-suggestion-repository.js";

const listQuery = z.object(pageQuery);

const selection = z
  .strictObject({
    mediaRootId: z.string(),
    evidence: z.enum([
      "folder_name",
      "extra",
      "short",
      "season_zero",
      "no_episode_number",
    ]),
    folder: z.string(),
    startsTicked: z.boolean(),
    mediaItemIds: uniqueMediaItemIds.optional(),
    exceptMediaItemIds: uniqueMediaItemIds.optional(),
  })
  .refine(
    ({ mediaItemIds, exceptMediaItemIds }) =>
      mediaItemIds === undefined || exceptMediaItemIds === undefined,
    { message: "Send mediaItemIds or exceptMediaItemIds, not both" },
  );

const answerBody = z.strictObject({
  fingerprint: z.string(),
  selections: z.array(selection).min(1, "selections must not be empty"),
});

/**
 * Registers the routes that list, accept, and decline suggested clip types.
 * Accepting and declining answer with how many files that settled: a file no
 * longer suggested as the request says is passed over, not an error, since a
 * scan or another tab may have changed it since the list was read. So is a
 * whole group, or one less its exceptions, when the list has changed at all.
 */
export function registerClipTypeSuggestionRoutes(
  server: FastifyInstance,
  suggestions: ClipTypeSuggestionRepository,
  schedules: ScheduleService,
  /** Told of accepted types, since only shows are checked for breaks. */
  breakScans: Pick<BreakScanService, "lookAgain">,
): void {
  server.get("/media-items/clip-type-suggestions", async (request, reply) => {
    const query = listQuery.safeParse(request.query);
    if (!query.success) return sendInvalidRequest(reply, query.error);
    return suggestions.list(query.data.limit, query.data.offset);
  });

  server.get("/media-items/clip-type-suggestions/count", async () => {
    const { total } = await suggestions.list(0, 0);
    return { total };
  });

  server.post(
    "/media-items/clip-type-suggestions/accept",
    async (request, reply) => {
      const body = answerBody.safeParse(request.body);
      if (!body.success) return sendInvalidRequest(reply, body.error);
      const acceptedItemCount = await schedules.applyInputChange(
        request.log,
        "clip_types_changed",
        suggestions.acceptChange(body.data),
      );
      breakScans.lookAgain();
      return { acceptedItemCount };
    },
  );

  server.post(
    "/media-items/clip-type-suggestions/decline",
    async (request, reply) => {
      const body = answerBody.safeParse(request.body);
      if (!body.success) return sendInvalidRequest(reply, body.error);
      const declinedItemCount = await suggestions.decline(body.data);
      return { declinedItemCount };
    },
  );
}
