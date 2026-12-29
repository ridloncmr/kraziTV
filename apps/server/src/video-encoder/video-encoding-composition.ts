import {
  createEncoderState,
  createFfmpegSignalPackager,
  type Clock,
  type SignalPackager,
  type TimerScheduler,
} from "@krazitv/signal";
import type { FastifyBaseLogger } from "fastify";
import type { Kysely } from "kysely";

import { toSignalLogger } from "../channels/runtime/signal-log.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { VideoEncoderService } from "./video-encoder-service.js";

interface VideoEncodingCompositionOptions {
  db: Kysely<DatabaseSchema>;
  log: FastifyBaseLogger;
  runtime: Clock & TimerScheduler;
  ffmpegPath: string;
  /** What the check of that FFmpeg found, which decides how it catches up. */
  hasCatchUpRate: boolean;
  offAirFontFile: string | undefined;
}

/**
 * Builds the encoder setting and the packager over one encoder state, so the
 * failures the packager reports turn off the hardware the setting offers it.
 */
export function composeVideoEncoding({
  db,
  log,
  runtime,
  ffmpegPath,
  hasCatchUpRate,
  offAirFontFile,
}: VideoEncodingCompositionOptions): {
  videoEncoder: VideoEncoderService;
  packager: SignalPackager;
} {
  const logger = toSignalLogger(log);
  const encoderState = createEncoderState({
    logger,
    timers: runtime,
    ffmpegPath,
  });
  const videoEncoder = new VideoEncoderService(db, encoderState);
  const packager = createFfmpegSignalPackager({
    logger,
    timers: runtime,
    clock: runtime,
    ffmpegPath,
    hasCatchUpRate,
    offAirFontFile,
    currentEncoder: () => videoEncoder.currentEncoder(),
    encoderEvidence: encoderState,
  });
  return { videoEncoder, packager };
}
