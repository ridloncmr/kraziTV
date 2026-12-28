import type { DecodeTools } from "../../child-process/contracts.js";
import type { BreakDetectionFacts } from "../contracts.js";
import { readFfmpegReport } from "../decoding/read-ffmpeg-report.js";
import {
  isSoundReportLine,
  parseSoundReport,
  type SoundFacts,
} from "./parse-sound-report.js";
import { rankSilences } from "./rank-silences.js";
import { buildSoundArguments } from "./sound-arguments.js";

/**
 * Decodes a file's first audio stream once for its ranked silences and its
 * loudness. A file with no sound has neither, and starts nothing.
 * Undefined means `stop` was aborted, which says nothing about the file.
 * Rejects with a BreakDetectionError when the file could not be decoded.
 */
export async function detectSilences(
  path: string,
  facts: BreakDetectionFacts,
  tools: DecodeTools,
  stop: AbortController,
): Promise<SoundFacts | undefined> {
  if (!facts.hasAudio) return { silences: [], loudnessLufs: null };

  const report = await readFfmpegReport(
    buildSoundArguments(path),
    isSoundReportLine,
    tools,
    stop,
  );
  if (report === undefined) return undefined;

  const { silences, loudnessLufs } = parseSoundReport(report, facts.durationMs);
  return { silences: rankSilences(silences, facts), loudnessLufs };
}
