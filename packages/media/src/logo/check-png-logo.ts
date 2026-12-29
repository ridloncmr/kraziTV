import { readFile } from "node:fs/promises";

import { NodeProcessSpawner, type ProcessSpawner } from "@krazitv/process";

import { withinBudget } from "../child-process/within-budget.js";
import { runFfprobe } from "../probe/ffprobe/run-ffprobe.js";
import { MediaProbeError } from "../probe/media-probe-error.js";
import { checkPngChunks } from "./check-png-chunks.js";
import { LogoRefusedError } from "./logo-refused-error.js";

// Twice the largest picture's pixels, at four 16-bit colors each.
const LARGEST_ALLOCATION_BYTES = 256 * 1024 * 1024;

interface PngLogoCheckOptions {
  /** Validated ffprobe executable, e.g. the server's resolved `FFPROBE_PATH`. */
  ffprobePath: string;
  /** Positive whole-millisecond budget, e.g. `FFPROBE_TIMEOUT_MS`. */
  timeoutMs: number;
  /** Starts ffprobe; replaced only by tests. */
  spawner?: ProcessSpawner;
}

/** The fields of ffprobe's report that decide whether a PNG can be a logo. */
interface PngReport {
  streams?: {
    codec_name?: string;
    nb_read_frames?: string;
  }[];
}

/**
 * Checks that an uploaded file is one still PNG of at most 4096 pixels on a
 * side, and safe for FFmpeg to open again later. Rejects with a
 * `LogoRefusedError` when it is not, and with a `MediaProbeError` when ffprobe
 * itself could not do its work. Reads the whole file into memory, so the caller
 * bounds the upload's size. The time limit covers ffprobe; the size bounds the
 * reading before it.
 */
export async function checkPngLogo(
  path: string,
  { spawner = new NodeProcessSpawner(), ...options }: PngLogoCheckOptions,
): Promise<void> {
  await checkPngChunks(await readFile(path));

  try {
    const { stdout } = await withinBudget(
      options.timeoutMs,
      undefined,
      (stop) => runFfprobe(buildArguments(path), { ...options, spawner }, stop),
    );
    const { streams } = JSON.parse(stdout.toString("utf8")) as PngReport;
    const picture = streams?.[0];
    if (picture?.codec_name !== "png" || picture.nb_read_frames !== "1") {
      throw new LogoRefusedError("not_png");
    }
  } catch (error) {
    if (
      error instanceof MediaProbeError &&
      error.code === "exited_with_error"
    ) {
      throw new LogoRefusedError("not_png");
    }
    throw error;
  }
}

/**
 * Builds the check. The upload is untrusted and named by nothing but its
 * bytes, so only the still PNG format may open it. The allocation limit
 * stands behind the chunk check, which has already bounded the picture.
 */
function buildArguments(path: string): string[] {
  return [
    ...["-v", "error", "-print_format", "json"],
    ...["-format_whitelist", "png_pipe", "-protocol_whitelist", "file"],
    ...["-max_alloc", String(LARGEST_ALLOCATION_BYTES), "-count_frames"],
    ...["-show_entries", "stream=codec_name,nb_read_frames"],
    ...["-i", path],
  ];
}
