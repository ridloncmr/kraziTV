import type { DecodeTools } from "../../child-process/contracts.js";
import type {
  BreakCandidate,
  BreakDetectionFacts,
  Silence,
  TimeSpan,
} from "../contracts.js";
import { ENOUGH_BLACK_SILENCES } from "../detection-thresholds.js";
import { reachesPastIgnoredEdges } from "../ignored-edges.js";
import { readFfmpegReport } from "../decoding/read-ffmpeg-report.js";
import { lengthMs, mergeSpans, overlapMs } from "../time-spans.js";
import {
  buildKeyframeArguments,
  buildWindowArguments,
} from "./black-arguments.js";
import { checkRounds, pictureWindows } from "./choose-windows.js";
import { pairBlackWithSilence } from "./pair-black-with-silence.js";
import { isBlackReportLine, parseBlackReport } from "./parse-black-report.js";

/**
 * Finds a file's break candidates, in file order, by decoding the picture only
 * around the silences `detectSilences` ranked. A file where that finds none,
 * such as one with no sound, has its keyframes checked instead.
 * Undefined means `stop` was aborted, which says nothing about the file.
 * Rejects with a BreakDetectionError when the file could not be decoded.
 */
export async function findCandidates(
  path: string,
  facts: BreakDetectionFacts,
  ranked: readonly Silence[],
  tools: DecodeTools,
  stop: AbortController,
): Promise<BreakCandidate[] | undefined> {
  // Drops black no break could ever be trusted in, as the silences were.
  const findBlack = async (args: string[]): Promise<TimeSpan[] | undefined> => {
    const report = await readFfmpegReport(args, isBlackReportLine, tools, stop);
    return (
      report &&
      parseBlackReport(report).filter((black) =>
        reachesPastIgnoredEdges(black, facts),
      )
    );
  };

  const black: TimeSpan[] = [];
  for (const silences of checkRounds(ranked, facts.isMovie)) {
    // One process per stretch: seeking to each beats one decode of the file.
    for (const window of pictureWindows(silences)) {
      const found = await findBlack(buildWindowArguments(path, window));
      if (found === undefined) return undefined;
      black.push(...found);
    }
    const blackSilences = silences.filter((silence) =>
      black.some((stretch) => overlapMs(silence, stretch) > 0),
    );
    if (blackSilences.length >= ENOUGH_BLACK_SILENCES) break;
  }
  if (black.length > 0) return pairBlackWithSilence(mergeSpans(black), ranked);

  const keyframes = await findBlack(buildKeyframeArguments(path));
  // The next keyframe that is not black can be seconds into the next scene, so
  // only the first black one is surely dark.
  return keyframes?.map((stretch) => ({
    instantMs: stretch.startMs,
    blackMs: lengthMs(stretch),
    silenceMs: null,
  }));
}
