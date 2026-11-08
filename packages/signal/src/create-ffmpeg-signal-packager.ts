import { spawnSync } from "node:child_process";
import { access, constants } from "node:fs/promises";

import { NodeProcessSpawner } from "@krazitv/process";

import type { Canvas } from "./ffmpeg/packaging/arguments/ffmpeg-arguments.js";
import { FfmpegSignalPackager } from "./ffmpeg/packaging/ffmpeg-signal-packager.js";
import type { Clock, TimerScheduler } from "./runtime/clock.js";
import type { SignalLogger } from "./runtime/signal-logger.js";
import type {
  SignalPackager,
  SignalPlayoutItem,
} from "./signal-packager/contracts.js";

export type CreateFfmpegSignalPackagerOptions = {
  logger: SignalLogger;
  timers: TimerScheduler;
  /** Times how long a first viewer's tune is held for the join backlog. */
  clock: Clock;
  /** The server's resolved `FFMPEG_PATH`; the one place its default lives. */
  ffmpegPath: string;
  terminationGraceMs?: number;
  itemReadinessTimeoutMs?: number;
  /** The server's resolved `FFMPEG_FONT_FILE`, for filler messages. */
  fillerFontFile?: string | undefined;
  /**
   * SPIKE (native canvas): encode each program at its source's display size,
   * capped at 1080p, so splices change frame size. Probes the file with
   * ffprobe synchronously when the item is prepared; never for production.
   */
  nativeCanvas?: boolean;
};

/** Creates the production FFmpeg packager without exposing process internals. */
export function createFfmpegSignalPackager(
  options: CreateFfmpegSignalPackagerOptions,
): SignalPackager {
  return new FfmpegSignalPackager({
    spawner: new NodeProcessSpawner(),
    isMediaPresent: isReadableFile,
    timers: options.timers,
    clock: options.clock,
    logger: options.logger,
    ffmpegPath: options.ffmpegPath,
    terminationGraceMs: options.terminationGraceMs,
    itemReadinessTimeoutMs: options.itemReadinessTimeoutMs,
    fillerFontFile: options.fillerFontFile,
    ...(options.nativeCanvas ? { canvasFor: probeNativeCanvas } : {}),
  });
}

const MAX_CANVAS: Canvas = { width: 1920, height: 1080 };

/**
 * SPIKE (native canvas): a program's display size in square pixels, from
 * ffprobe's width, height, and sample aspect ratio, scaled down to fit
 * 1080p and rounded to even numbers; filler and unreadable media keep the
 * default. Blocks the event loop for one ffprobe run, which a spike accepts.
 */
function probeNativeCanvas(item: SignalPlayoutItem): Canvas | undefined {
  if (item.kind !== "program") return undefined;
  const result = spawnSync(
    process.env.FFPROBE_PATH || "ffprobe",
    [
      ...["-v", "error", "-select_streams", "v:0"],
      ...[
        "-show_entries",
        "stream=width,height,sample_aspect_ratio,avg_frame_rate",
      ],
      ...["-of", "json", item.mediaPath],
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (result.status !== 0) return undefined;
  const stream = (
    JSON.parse(result.stdout) as { streams?: Array<Record<string, unknown>> }
  ).streams?.[0];
  const width = Number(stream?.width);
  const height = Number(stream?.height);
  if (!(width > 0 && height > 0)) return undefined;
  const sar = /^(\d+):(\d+)$/.exec(
    typeof stream?.sample_aspect_ratio === "string"
      ? stream.sample_aspect_ratio
      : "1:1",
  );
  const sarRatio =
    sar && Number(sar[2]) > 0 ? Number(sar[1]) / Number(sar[2]) : 1;
  let displayWidth = width * (sarRatio > 0 ? sarRatio : 1);
  let displayHeight = height;
  const fit = Math.min(
    1,
    MAX_CANVAS.width / displayWidth,
    MAX_CANVAS.height / displayHeight,
  );
  displayWidth *= fit;
  displayHeight *= fit;
  const even = (value: number): number =>
    Math.max(2, Math.round(value / 2) * 2);
  // SPIKE (native frame rate): keep the source's rate when it is sane,
  // between 10 and 60 fps, else the 30 fps default.
  const rate = /^(\d+)\/(\d+)$/.exec(
    typeof stream?.avg_frame_rate === "string" ? stream.avg_frame_rate : "",
  );
  const fps = rate ? Number(rate[1]) / Number(rate[2]) : 0;
  const frameRate =
    process.env.KRAZITV_SPIKE_NATIVE_FPS === "1" && fps >= 10 && fps <= 60
      ? `${rate?.[1]}/${rate?.[2]}`
      : undefined;
  return {
    width: even(displayWidth),
    height: even(displayHeight),
    ...(frameRate === undefined ? {} : { frameRate }),
  };
}

/**
 * Reports a file as missing only when the filesystem says it is absent or
 * unreadable. Any other error, such as a flaky mount, is left for FFmpeg to
 * report. Asynchronous, so a stalled mount blocks a worker thread, never the
 * event loop.
 */
async function isReadableFile(path: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return !(code === "ENOENT" || code === "ENOTDIR" || code === "EACCES");
  }
}
