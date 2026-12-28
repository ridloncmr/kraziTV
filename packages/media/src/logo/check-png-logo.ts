import { readFile } from "node:fs/promises";

import { NodeProcessSpawner, type ProcessSpawner } from "@krazitv/process";

import type { StopReason } from "../child-process/run-child-process.js";
import { runFfprobe } from "../probe/ffprobe/run-ffprobe.js";
import { MediaProbeError } from "../probe/media-probe-error.js";
import { holdsOversizedData } from "./holds-oversized-data.js";
import { LogoRefusedError } from "./logo-refused-error.js";

const LONGEST_SIDE = 4096;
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
    width?: number;
    height?: number;
    nb_read_frames?: string;
  }[];
}

/**
 * Checks that an uploaded file is one still PNG of at most 4096 pixels on a
 * side, and safe for FFmpeg to open again later. Rejects with a
 * `LogoRefusedError` when it is not, and with a `MediaProbeError` when ffprobe
 * itself could not do its work. Reads the whole file into memory, so the caller
 * bounds the upload's size.
 */
export async function checkPngLogo(
  path: string,
  { spawner = new NodeProcessSpawner(), ...options }: PngLogoCheckOptions,
): Promise<void> {
  const stop = new AbortController();
  const timer = setTimeout(
    () => stop.abort("timed_out" satisfies StopReason),
    options.timeoutMs,
  );
  try {
    const { stdout, stderrTail } = await runFfprobe(
      buildArguments(path),
      { ...options, spawner },
      stop,
    );
    judge(
      JSON.parse(stdout.toString("utf8")) as PngReport,
      stderrTail.toString("utf8"),
    );
    // ffprobe accepts a picture whose text it could not expand.
    if (await holdsOversizedData(await readFile(path))) {
      throw new LogoRefusedError("oversized_data");
    }
  } catch (error) {
    if (
      error instanceof MediaProbeError &&
      error.code === "exited_with_error"
    ) {
      throw new LogoRefusedError("not_png");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Builds the check. The upload is untrusted and named by nothing but its
 * bytes, so only the PNG formats may open it: a playlist would otherwise have
 * ffprobe fetch the addresses it lists. The pixel limit stops an enormous
 * picture before memory is taken for it, and the allocation limit stops text
 * or a color profile that expands to gigabytes.
 */
function buildArguments(path: string): string[] {
  return [
    ...["-v", "error", "-print_format", "json"],
    ...["-format_whitelist", "png_pipe,apng", "-protocol_whitelist", "file"],
    ...["-max_pixels", String(LONGEST_SIDE ** 2)],
    ...["-max_alloc", String(LARGEST_ALLOCATION_BYTES), "-count_frames"],
    ...["-show_entries", "stream=codec_name,width,height,nb_read_frames"],
    ...["-i", path],
  ];
}

/** Throws the first reason the reported picture cannot be a logo. */
function judge({ streams }: PngReport, stderr: string): void {
  const picture = streams?.[0];
  // ffprobe names an animated PNG's codec apart from a still one's.
  if (picture?.codec_name === "apng" || Number(picture?.nb_read_frames) > 1) {
    throw new LogoRefusedError("animated");
  }
  const { width = 0, height = 0 } = picture ?? {};
  // Past the pixel limit ffprobe reports no size, and only its log says why.
  if (
    Math.max(width, height) > LONGEST_SIDE ||
    stderr.includes("max pixel count")
  ) {
    throw new LogoRefusedError("too_large");
  }
  if (picture?.codec_name !== "png" || picture.nb_read_frames !== "1") {
    throw new LogoRefusedError("not_png");
  }
}
