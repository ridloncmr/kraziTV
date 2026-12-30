import {
  DOES_NOT_WORK,
  doesProgramWork,
} from "../../child-process/does-program-work.js";
import { withinBudget } from "../../child-process/within-budget.js";
import type { ChapterMark } from "../contracts.js";
import { MediaProbeError } from "../media-probe-error.js";
import { buildFfprobeArguments } from "./ffprobe-arguments.js";
import { parseFfprobeOutput } from "./parse-ffprobe-output.js";
import {
  runFfprobe,
  spawnError,
  stopError,
  type FfprobeTools,
} from "./run-ffprobe.js";

/**
 * Reads one file's chapter marks with a single ffprobe run. Unlike a probe it
 * never decodes, even when the header does not say whether the picture is
 * interlaced. Rejects with a MediaProbeError when the marks cannot be read,
 * which is `spawn_failed` when ffprobe itself is what does not work.
 */
export async function readChapters(
  path: string,
  tools: FfprobeTools,
  signal: AbortSignal,
): Promise<ChapterMark[]> {
  if (signal.aborted) throw stopError("cancelled", tools.timeoutMs);
  return withinBudget(tools.timeoutMs, signal, async (stop) => {
    try {
      const { stdout } = await runFfprobe(
        buildFfprobeArguments(path),
        tools,
        stop,
      );
      return parseFfprobeOutput(stdout.toString("utf8")).chapters;
    } catch (error) {
      const isKnown =
        error instanceof MediaProbeError && error.code === "spawn_failed";
      if (isKnown || stop.signal.aborted) throw error;
      const { ffprobePath, spawner } = tools;
      const isFileAtFault = await doesProgramWork(
        "ffprobe",
        ffprobePath,
        spawner,
        stop.signal,
      );
      if (isFileAtFault || stop.signal.aborted) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw spawnError(
        new Error(`${DOES_NOT_WORK} (${detail})`, { cause: error }),
      );
    }
  });
}
