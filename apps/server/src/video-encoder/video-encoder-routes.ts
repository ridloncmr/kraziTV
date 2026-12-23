import type { FastifyInstance } from "fastify";
import { z } from "zod";

import type { ChannelStreams } from "../channels/contracts.js";
import { sendApiError, sendInvalidRequest } from "../http/api-error.js";
import type { VideoEncoderService } from "./video-encoder-service.js";

const choiceBody = z.strictObject({ choice: z.enum(["auto", "software"]) });

/**
 * Registers the server-wide video encoder setting. Every answer is the whole
 * report, so the settings view never has to combine two of them.
 */
export function registerVideoEncoderRoutes(
  server: FastifyInstance,
  videoEncoder: VideoEncoderService,
  channelStreams: Pick<ChannelStreams, "hasWorkers">,
): void {
  server.get("/settings/video-encoder", async () => videoEncoder.report());

  server.put("/settings/video-encoder", async (request, reply) => {
    const body = choiceBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }
    await videoEncoder.save(body.data.choice);
    return videoEncoder.report();
  });

  // Refused while anything airs: the test would slow the broadcast, and the
  // broadcast would make the encoder look slower than it is.
  server.post("/settings/video-encoder/test", async (_request, reply) => {
    if (channelStreams.hasWorkers()) {
      return sendApiError(
        reply,
        409,
        "channels_airing",
        "A channel is on the air. Stop watching every channel, then test the encoder again.",
      );
    }
    await videoEncoder.check();
    return videoEncoder.report();
  });
}
