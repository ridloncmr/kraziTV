import type { BroadcastProfile } from "@krazitv/signal";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import type { ChannelRepository } from "../channels/repository/channel-repository.js";
import type { StopInterrupted } from "../channels/runtime/settle-runtime-stop.js";
import {
  sendApiError,
  sendChannelDisabled,
  sendChannelNotFound,
  sendInvalidRequest,
} from "../http/api-error.js";
import { idParams } from "../http/request-schemas.js";
import type { BroadcastProfileRepository } from "./broadcast-profile-repository.js";

// A ceiling the encoder cannot keep up with now is still saved: the item airs
// at 1080p until it can (broadcast profiles spec 0004).
const profileBody = z.strictObject({
  sizeMode: z.enum(["auto", "fixed"]),
  ceiling: z.literal([480, 720, 1080, 1440, 2160]),
  quality: z.enum(["better", "normal", "smaller"]),
  effort: z.enum(["low", "medium", "high", "highest"]),
  deinterlace: z.enum(["when_needed", "never", "always"]),
  narrowAspect: z.enum(["native", "pillarbox"]),
  sound: z.enum(["stereo", "surround"]),
}) satisfies z.ZodType<BroadcastProfile>;

/**
 * Registers the routes that read and replace a channel's broadcast profile,
 * and the restart that puts a saved one on the air.
 * Validation and status mapping live only here.
 */
export function registerBroadcastProfileRoutes(
  server: FastifyInstance,
  profiles: BroadcastProfileRepository,
  channels: ChannelRepository,
  stopInterrupted: StopInterrupted,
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

  // Only stops the worker; the next tune starts one with the saved profile. An
  // unwatched channel has no worker, so its restart succeeds with no effect.
  server.post("/channels/:id/broadcast-restart", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const channel = await channels.findById(id);
    if (channel === undefined) return sendChannelNotFound(reply, id);
    if (!channel.enabled) return sendChannelDisabled(reply, id);
    if (!(await stopInterrupted(id, request.log))) {
      return sendApiError(
        reply,
        503,
        "channel_runtime_cleanup_failed",
        "The channel's broadcast did not finish stopping; retry the restart to finish cleanup",
        { channelId: id, operation: "restart", retryable: true },
      );
    }
    return reply.status(204).send();
  });
}
