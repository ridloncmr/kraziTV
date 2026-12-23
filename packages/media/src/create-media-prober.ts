import { stat } from "node:fs/promises";

import { NodeProcessSpawner } from "@krazitv/process";

import type { MediaProber } from "./probe/contracts.js";
import { FfprobeMediaProber } from "./probe/ffprobe-media-prober.js";

interface MediaProberConfig {
  /** Validated ffprobe executable, e.g. the server's resolved `FFPROBE_PATH`. */
  ffprobePath: string;
  /** Validated FFmpeg executable, e.g. the server's resolved `FFMPEG_PATH`. */
  ffmpegPath: string;
  /** Validated positive per-probe timeout, e.g. `FFPROBE_TIMEOUT_MS`. */
  timeoutMs: number;
}

/** Builds the production prober without exposing the process and file seams. */
export function createMediaProber(config: MediaProberConfig): MediaProber {
  return new FfprobeMediaProber({
    ...config,
    spawner: new NodeProcessSpawner(),
    stat,
  });
}
