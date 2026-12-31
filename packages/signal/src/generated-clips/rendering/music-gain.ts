import { readLoudnessLine } from "@krazitv/process";

import { levelingGainDb } from "../../krazi-morph/plan-volume.js";
import { buildLoudnessArguments } from "../arguments/clip-arguments.js";
import type { GeneratedClip } from "../contracts.js";
import { ClipRenderError } from "./clip-render-error.js";
import { runClipFfmpeg, type ClipRenderTools } from "./run-clip-ffmpeg.js";

const PEAK = /^\s+Peak:\s+(\S+) dBFS$/;
/**
 * The highest a peak may be, in dB over full scale. Sound music has peaks a
 * little over it, and up to 8 dB when six speakers are mixed into two. Only a
 * damaged file decodes to more, and it would air as a blast.
 */
const HIGHEST_PEAK_DB = 12;

/**
 * Finds the gain that brings a clip's music to the loudness of typical
 * television, by the rule that levels every other clip. A clip with no music, or
 * only silence, needs none. Settles and rejects as `runClipFfmpeg` does, and also
 * rejects, with the clip at fault, when the music is too damaged to play.
 */
export async function findMusicGain(
  { musicFile, lengthMs }: GeneratedClip,
  tools: ClipRenderTools,
  stop: AbortController,
  redactions: readonly string[],
): Promise<number> {
  if (musicFile === null) return 0;
  let measured: number | null | undefined;
  let isDamaged = false;
  await runClipFfmpeg(
    buildLoudnessArguments(musicFile, lengthMs),
    tools,
    stop,
    redactions,
    {
      onStderrLine: (line) => {
        const loudness = readLoudnessLine(line);
        if (loudness !== undefined) measured = loudness;
        const peakDb = PEAK.exec(line)?.[1];
        // Silence has a peak of `-inf`. Anything else that is no number is damage.
        if (peakDb !== undefined && peakDb !== "-inf") {
          isDamaged = !(Number(peakDb) <= HIGHEST_PEAK_DB);
        }
      },
    },
  );
  if (stop.signal.aborted) return 0;
  // A clean end without the report is no working FFmpeg, such as an empty file
  // in its place.
  if (measured === undefined) {
    throw new ClipRenderError(false, "FFmpeg did not measure the music");
  }
  if (isDamaged) {
    throw new ClipRenderError(
      true,
      "The music file is damaged: it decodes to sound far past full scale",
    );
  }
  return measured === null ? 0 : levelingGainDb(measured, null);
}
