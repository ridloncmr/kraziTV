import type { Silence } from "../contracts.js";
import {
  MIN_DEEP_SILENCE_MS,
  MIN_SILENCE_MS,
} from "../detection-thresholds.js";

const SILENCE_EDGE =
  /^\[ametadata@(quiet|deep) @ \w+\] lavfi\.silence_(start|end)=(\S+)$/;
const LOUDNESS = /^\s+I:\s+(\S+) LUFS$/;

// What `ebur128` reports when no sound was loud enough to measure.
const UNMEASURED_LUFS = -70;

/** One detector's stretch while its end may still be unknown. */
interface Stretch {
  startMs: number;
  endMs: number | null;
  /** How many filter graphs had already closed when it began. */
  graph: number;
}

/** What one sound decode learned about a file. */
export interface SoundFacts {
  silences: Silence[];
  /** The whole file's integrated loudness, or null when no one figure is known. */
  loudnessLufs: number | null;
}

/** Whether a line belongs to the report, so a caller can drop the rest as it arrives. */
export function isSoundReportLine(line: string): boolean {
  return SILENCE_EDGE.test(line) || LOUDNESS.test(line);
}

/**
 * Reads the silences, in file order, and the loudness that
 * `buildSoundArguments` has FFmpeg print. FFmpeg reports no end for a silence
 * that outlasts the sound, so that one ends with the file.
 *
 * When the channel layout changes mid-file, FFmpeg closes its filters and
 * starts new ones, printing a loudness for each part. One part's loudness never
 * stands for a file with several measured parts, and a silence the change cut
 * off counts only for the time that was proven.
 */
export function parseSoundReport(
  lines: readonly string[],
  durationMs: number,
): SoundFacts {
  const stretches = { quiet: [] as Stretch[], deep: [] as Stretch[] };
  const loudnesses: number[] = [];
  for (const line of lines) {
    const loudness = LOUDNESS.exec(line);
    if (loudness !== null) loudnesses.push(Number(loudness[1]));

    const edge = SILENCE_EDGE.exec(line);
    if (edge === null) continue;
    const ms = Math.round(Number(edge[3]) * 1_000);
    if (!Number.isFinite(ms)) continue;
    const found = stretches[edge[1] as keyof typeof stretches];
    const latest = found.at(-1);
    if (edge[2] === "start") {
      found.push({ startMs: ms, endMs: null, graph: loudnesses.length });
    } else if (latest?.endMs === null) {
      latest.endMs = ms;
    }
  }

  const lastGraph = loudnesses.length - 1;
  const close = (found: Stretch[], provenMs: number) =>
    found.map(({ startMs, endMs, graph }) => ({
      startMs,
      endMs: endMs ?? (graph < lastGraph ? startMs + provenMs : durationMs),
    }));
  const deep = close(stretches.deep, MIN_DEEP_SILENCE_MS);
  const [measured, another] = loudnesses.filter(
    (lufs) => lufs > UNMEASURED_LUFS,
  );
  return {
    silences: close(stretches.quiet, MIN_SILENCE_MS).map((silence) => ({
      ...silence,
      deepMs: overlapMs(silence, deep),
    })),
    loudnessLufs: another === undefined ? (measured ?? null) : null,
  };
}

/** Adds up how much of one stretch the others cover; they never overlap each other. */
function overlapMs(
  { startMs, endMs }: Pick<Silence, "startMs" | "endMs">,
  others: Pick<Silence, "startMs" | "endMs">[],
): number {
  return others.reduce(
    (total, other) =>
      total +
      Math.max(
        0,
        Math.min(endMs, other.endMs) - Math.max(startMs, other.startMs),
      ),
    0,
  );
}
