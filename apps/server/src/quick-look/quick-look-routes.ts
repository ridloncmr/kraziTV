import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { sendInvalidRequest } from "../http/api-error.js";
import type { QuickLookService } from "./quick-look-service.js";

const settingBody = z.strictObject({ enabled: z.boolean() });

/**
 * Registers the daily look's setting. A write answers as soon as it is stored,
 * with `looking` true when it started a pass, so the caller can read again
 * until that pass ends.
 */
export function registerQuickLookRoutes(
  server: FastifyInstance,
  quickLook: Pick<QuickLookService, "report" | "save">,
): void {
  server.get("/settings/quick-look", async () => quickLook.report());

  server.put("/settings/quick-look", async (request, reply) => {
    const body = settingBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }
    await quickLook.save(body.data.enabled);
    return quickLook.report();
  });
}
