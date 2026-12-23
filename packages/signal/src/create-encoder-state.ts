import { NodeProcessSpawner } from "@krazitv/process";

import type { TimerScheduler } from "./runtime/clock.js";
import type { SignalLogger } from "./runtime/signal-logger.js";
import { detectEncoder } from "./video-encoder/detect-encoder.js";
import { EncoderState } from "./video-encoder/encoder-state.js";
import { listRenderNodes } from "./video-encoder/render-nodes.js";

type CreateEncoderStateOptions = {
  logger: SignalLogger;
  timers: TimerScheduler;
  /** The server's resolved `FFMPEG_PATH`, the FFmpeg that will encode programs. */
  ffmpegPath: string;
};

/** Creates the server-wide encoder state over real FFmpeg and this machine's devices. */
export function createEncoderState({
  logger,
  timers,
  ffmpegPath,
}: CreateEncoderStateOptions): EncoderState {
  const spawner = new NodeProcessSpawner();
  return new EncoderState({
    logger,
    detect: (signal) =>
      detectEncoder(
        { spawner, timers, logger, ffmpegPath, listRenderNodes },
        signal,
      ),
  });
}
