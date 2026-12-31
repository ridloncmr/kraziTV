import { levelingGainDb } from "../../krazi-morph/plan-volume.js";
import { buildLoudnessArguments } from "../arguments/clip-arguments.js";
import type { GeneratedClip } from "../contracts.js";
import { ClipRenderError } from "./clip-render-error.js";
import { runClipFfmpeg, type ClipRenderTools } from "./run-clip-ffmpeg.js";

const LOUDNESS = /^\s+I:\s+(\S+) LUFS$/;
/** What FFmpeg reports when no sound was loud enough to measure. */
const UNMEASURED_LUFS = -70;

/**
 * Finds the gain that brings a clip's music to the loudness of typical
 * television, by the rule that levels every other clip. A clip with no music, or
 * only silence, needs none. Settles and rejects as `runClipFfmpeg` does.
 */
export async function findMusicGain(
  { musicFile, lengthMs }: GeneratedClip,
  tools: ClipRenderTools,
  stop: AbortController,
  redactions: readonly string[],
): Promise<number> {
  if (musicFile === null) return 0;
  let measured: number | undefined;
  await runClipFfmpeg(
    buildLoudnessArguments(musicFile, lengthMs),
    tools,
    stop,
    redactions,
    {
      onStderrLine: (line) => {
        const loudness = LOUDNESS.exec(line)?.[1];
        if (loudness !== undefined) measured = Number(loudness);
      },
    },
  );
  if (stop.signal.aborted) return 0;
  // A clean end without the report is no working FFmpeg, such as an empty file
  // in its place.
  if (measured === undefined) {
    throw new ClipRenderError(false, "FFmpeg did not measure the music");
  }
  return measured > UNMEASURED_LUFS ? levelingGainDb(measured, null) : 0;
}
