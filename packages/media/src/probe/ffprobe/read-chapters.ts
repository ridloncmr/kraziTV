import { withinBudget } from "../../child-process/within-budget.js";
import type { ChapterMark } from "../contracts.js";
import { buildFfprobeArguments } from "./ffprobe-arguments.js";
import { parseFfprobeOutput } from "./parse-ffprobe-output.js";
import { runFfprobe, stopError, type FfprobeTools } from "./run-ffprobe.js";

/**
 * Reads one file's chapter marks with a single ffprobe run. Unlike a probe it
 * never decodes, even when the header does not say whether the picture is
 * interlaced. Rejects with a MediaProbeError when the marks cannot be read.
 */
export async function readChapters(
  path: string,
  tools: FfprobeTools,
  signal: AbortSignal,
): Promise<ChapterMark[]> {
  if (signal.aborted) throw stopError("cancelled", tools.timeoutMs);
  return withinBudget(tools.timeoutMs, signal, async (stop) => {
    const { stdout } = await runFfprobe(
      buildFfprobeArguments(path),
      tools,
      stop,
    );
    return parseFfprobeOutput(stdout.toString("utf8")).chapters;
  });
}
