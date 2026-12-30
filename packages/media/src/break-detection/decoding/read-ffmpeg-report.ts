import type { DecodeTools } from "../../child-process/contracts.js";
import { FfmpegStartError } from "../ffmpeg-start-error.js";
import { runFfmpegDecode } from "./run-ffmpeg-decode.js";

/**
 * Runs one decode and keeps the stderr lines a filter's report is made of,
 * however many there are, dropping the rest as they arrive. Undefined and
 * rejections mean what they do for `runFfmpegDecode`. The arguments must have
 * FFmpeg log at `info`: it then always describes the file, so one that says
 * nothing is no working FFmpeg, such as an empty file in its place, and its
 * clean exit must not pass for a file with nothing in it.
 */
export async function readFfmpegReport(
  args: string[],
  isReportLine: (line: string) => boolean,
  tools: DecodeTools,
  stop: AbortController,
): Promise<string[] | undefined> {
  const report: string[] = [];
  let hasSpoken = false;
  const output = await runFfmpegDecode(args, tools, stop, {
    onStderrLine: (line) => {
      hasSpoken = true;
      if (isReportLine(line)) report.push(line);
    },
  });
  if (output === undefined) return undefined;
  if (!hasSpoken) throw new FfmpegStartError("it ended without a word");
  return report;
}
