import { NodeProcessSpawner } from "@krazitv/process";

import { ClipRenderer } from "./generated-clips/rendering/clip-renderer.js";
import type { SignalLogger } from "./runtime/signal-logger.js";

type CreateClipRendererOptions = {
  logger: SignalLogger;
  /** The server's resolved `FFMPEG_PATH`. */
  ffmpegPath: string;
  /** The server's resolved `FFMPEG_FONT_FILE`, for a clip's words. */
  fontFile?: string | undefined;
};

/**
 * Creates the one renderer of generated clips. Its FFmpeg gives way to
 * everything else, on the processor and on the drive, and leaves no core file
 * when it crashes, so no channel on the air is held up by a clip.
 */
export function createClipRenderer({
  logger,
  ffmpegPath,
  fontFile,
}: CreateClipRendererOptions): ClipRenderer {
  const onFailure = (error: unknown): void =>
    logger.warn("clip_render_limits_not_set", {
      reason: error instanceof Error ? error.message : String(error),
    });
  return new ClipRenderer({
    ffmpegPath,
    fontFile,
    spawner: new NodeProcessSpawner({
      lowPriority: { onFailure, yieldsDrive: true },
      skipsCoreFile: { onFailure },
    }),
    versionSpawner: new NodeProcessSpawner({ lowPriority: { onFailure } }),
  });
}
