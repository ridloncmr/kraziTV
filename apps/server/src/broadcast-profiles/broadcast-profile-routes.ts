import type { BroadcastProfile } from "@krazitv/signal";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import type { ChannelRepository } from "../channels/repository/channel-repository.js";
import { sendChannelNotFound, sendInvalidRequest } from "../http/api-error.js";
import { idParams } from "../http/request-schemas.js";
import type { BroadcastProfileRepository } from "./broadcast-profile-repository.js";

// The ceilings above 1080 are refused until the server can say whether a
// hardware encoder keeps up with them (broadcast profiles spec 0004).
const profileBody = z.strictObject({
  sizeMode: z.enum(["auto", "fixed"]),
  ceiling: z.literal([480, 720, 1080]),
  quality: z.enum(["better", "normal", "smaller"]),
  effort: z.enum(["low", "medium", "high", "highest"]),
  deinterlace: z.enum(["when_needed", "never", "always"]),
  narrowAspect: z.enum(["native", "pillarbox"]),
}) satisfies z.ZodType<BroadcastProfile>;

/**
 * Registers the routes that read and replace a channel's broadcast profile.
 * Validation and status mapping live only here.
 */
export function registerBroadcastProfileRoutes(
  server: FastifyInstance,
  profiles: BroadcastProfileRepository,
  channels: ChannelRepository,
): void {
  server.get("/channels/:id/broadcast-profile", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    if ((await channels.findById(id)) === undefined) {
      return sendChannelNotFound(reply, id);
    }
    return profiles.read(id);
  });

  // A save changes nothing on the air: a running broadcast keeps the profile
  // it started with.
  server.put("/channels/:id/broadcast-profile", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = profileBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }
    return (await profiles.save(id, body.data))
      ? body.data
      : sendChannelNotFound(reply, id);
  });
}
