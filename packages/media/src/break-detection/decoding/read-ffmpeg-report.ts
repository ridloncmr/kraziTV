import type { DecodeTools } from "../../child-process/contracts.js";
import { runFfmpegDecode } from "./run-ffmpeg-decode.js";

/**
 * Runs one decode and keeps the stderr lines a filter's report is made of,
 * however many there are, dropping the rest as they arrive. Undefined and
 * rejections mean what they do for `runFfmpegDecode`.
 */
export async function readFfmpegReport(
  args: string[],
  isReportLine: (line: string) => boolean,
  tools: DecodeTools,
  stop: AbortController,
): Promise<string[] | undefined> {
  const report: string[] = [];
  const output = await runFfmpegDecode(args, tools, stop, {
    onStderrLine: (line) => {
      if (isReportLine(line)) report.push(line);
    },
  });
  return output && report;
}
