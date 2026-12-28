import type { FastifyInstance } from "fastify";

import { sendApiError, sendMediaItemNotFound } from "../../http/api-error.js";
import { toApiTimestampOrNull } from "../../http/api-timestamp.js";
import { idParams } from "../../http/request-schemas.js";
import type { BreakScanService } from "../break-scan-service.js";
import type { ItemBreaks } from "../contracts.js";

/**
 * Registers the routes that read one item's breaks and ask for a check of it.
 * A check runs in the background, so its caller reads the breaks again until
 * `request` is null.
 */
export function registerBreakScanRoutes(
  server: FastifyInstance,
  breakScans: Pick<BreakScanService, "read" | "request">,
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
        return sendApiError(
          reply,
          409,
          "media_item_unavailable",
          "The last scan could not read this file",
          { mediaItemId: id },
        );
    }
  });
}

/** Gives instants of the day as the API does; those inside the file stay milliseconds. */
function toApiItemBreaks({ finishedAt, ...breaks }: ItemBreaks) {
  return { ...breaks, finishedAt: toApiTimestampOrNull(finishedAt) };
}
