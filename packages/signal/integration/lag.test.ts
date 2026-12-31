import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SelectedPlayoutItem } from "../src/index.js";
import type { SelectedProgram } from "../src/testing/selected-program.js";
import { decodeCapture } from "./captured-frames.js";
import { expectContinuousCounters, lagAtJoinsMs } from "./captured-packets.js";
import { longestSoundHoleMs } from "./captured-sound.js";
import {
  captureBroadcast,
  CHANNEL,
  makeTonedClip,
  MAX_SOUND_HOLE_MS,
  program,
  runFfmpeg,
  videoFacts,
} from "./real-ffmpeg.js";

const FILM = { num: 24_000, den: 1_001 };
const NTSC = { num: 30_000, den: 1_001 };
const PAL = { num: 25, den: 1 };
const FAST = { num: 60, den: 1 };
/** How far ahead the next FFmpeg process starts; production uses the same. */
const PREPARE_LEAD_MS = 3_000;
const JOINS = 40;
/** What a show plays between breaks: a whole number of its frames. */
const PART_FRAMES = 72;
const PART_MS = 3_003;
const SHOW_MS = JOINS * 1_100;
/** Mean luma every show frame is above and every clip frame below. */
const SHOW_FLOOR = 180;
/** The lag of about four joins with nothing to make up for it. */
const MAX_LAG_MS = 150;
/**
 * The same where nothing but whole programs air. They give up their ends only
 * past a fifth of a second, which seven joins of them add up to.
 */
const MAX_PROGRAMS_LAG_MS = 320;

interface MediaFile {
  path: string;
  facts: ReturnType<typeof videoFacts>;
}

let fixtureDirectory: string;
let show: MediaFile;
let clips: (MediaFile & { airtimeMs: number })[];
/** The clips' files and one more rate, each aired as a program. */
let programs: typeof clips;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-lag-"));
  show = makeFile("show", "white", FILM, 48_000, SHOW_MS / 1_000);
  clips = [
    { ...makeFile("pal", "gray", PAL, 44_100, 5), airtimeMs: 3_137 },
    { ...makeFile("ntsc", "gray", NTSC, 32_000, 5), airtimeMs: 3_004 },
    { ...makeFile("fast", "gray", FAST, 48_000, 5), airtimeMs: 3_271 },
  ];
  programs = [
    { ...makeFile("film-program", "gray", FILM, 48_000, 5), airtimeMs: 3_211 },
    ...clips,
  ];
}, 120_000);

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

/** Makes one small toned file of one shade and records what a scan would know of it. */
function makeFile(
  name: string,
  shade: string,
  frameRate: typeof FILM,
  soundRate: number,
  seconds: number,
): MediaFile {
  const path = join(fixtureDirectory, `${name}.mkv`);
  makeTonedClip(
    path,
    `color=c=${shade}:s=320x240:r=${frameRate.num}/${frameRate.den}`,
    { seconds },
    ...["-ar", `${soundRate}`],
  );
  return { path, facts: videoFacts(320, 240, { frameRate }) };
}

/** Lays items back to back from `startsAt`, one more than there are joins. */
function layOut(
  startsAt: number,
  itemAt: (index: number, at: number) => SelectedPlayoutItem,
): readonly [SelectedProgram, ...SelectedPlayoutItem[]] {
  const items: SelectedPlayoutItem[] = [];
  for (let index = 0; index <= JOINS; index += 1) {
    items.push(itemAt(index, items.at(-1)?.endsAt ?? startsAt));
  }
  return items as [SelectedProgram, ...SelectedPlayoutItem[]];
}

/** The file a rotation gives an item, which every index has. */
function fileAt<T>(files: readonly T[], index: number): T {
  const file = files[index % files.length];
  if (file === undefined) throw new Error("No file to air");
  return file;
}

/** One whole program, which fills its airtime or leaves `tailMs` of it black. */
function wholeProgram(index: number, at: number, tailMs = 0): SelectedProgram {
  const { path, facts, airtimeMs } = fileAt(programs, index);
  return program(`program-${index}`, path, at, airtimeMs, {
    sourceFacts: facts,
    durationMs: airtimeMs - tailMs,
  });
}

/** One clip on the show's canvas. */
function clip(index: number, at: number): SelectedProgram {
  const { path, facts, airtimeMs } = fileAt(clips, index);
  return program("show", path, at, airtimeMs, {
    position: index,
    mediaItemId: `clip-${index}`,
    sourceFacts: facts,
    clip: {
      kind: "commercial",
      canvasSource: { sourceFacts: show.facts, sourceHints: null },
      programLoudnessLufs: null,
    },
  });
}

/** The next part of the show after `parts` of them. */
function showPart(index: number, at: number, parts: number): SelectedProgram {
  return program("show", show.path, at, PART_MS, {
    position: index,
    durationMs: SHOW_MS,
    startOffsetMs: parts * PART_MS,
    sourceFacts: show.facts,
  });
}

/**
 * Airs a channel and answers its recording, with how far behind the schedule a
 * viewer is at each join after the first.
 */
async function recordLag(
  itemAt: (index: number, at: number) => SelectedPlayoutItem,
): Promise<{ capture: Buffer; lagsMs: number[] }> {
  const airedMs = layOut(0, itemAt).at(-1)?.startsAt ?? Number.NaN;
  const { capture, chunks, arrivals, startsAt } = await captureBroadcast(
    (at) => layOut(at, itemAt),
    { captureMs: airedMs + 1_000, prepareLeadMs: PREPARE_LEAD_MS },
  );
  const boundaries = layOut(startsAt, itemAt)
    .slice(1)
    .map((item) => item.startsAt);
  return { capture, lagsMs: lagAtJoinsMs(chunks, arrivals, boundaries) };
}

/** How many frames each part of the show aired, in order. */
function framesPerPart(capture: Buffer): number[] {
  const parts: number[] = [];
  let wasShow = false;
  for (const { brightness } of decodeCapture(capture).frames) {
    const isShow = brightness > SHOW_FLOOR;
    if (isShow) parts.push((wasShow ? (parts.pop() ?? 0) : 0) + 1);
    wasShow = isShow;
  }
  return parts;
}

describe("real FFmpeg lag", () => {
  it("leaves a viewer no further behind the schedule after forty joins than after a few", async () => {
    const [withBreaks, programsOnly, withBlack] = await Promise.all([
      recordLag((index, at) =>
        index % 3 === 0 ? showPart(index, at, index / 3) : clip(index, at),
      ),
      recordLag(wholeProgram),
      recordLag((index, at) => {
        if (index % 4 === 0) return wholeProgram(index, at, 500);
        if (index % 4 !== 2) return clip(index, at);
        return {
          kind: "off_air",
          channelId: CHANNEL,
          scheduleRevision: 7,
          message: "Programming resumes at 8:00 PM",
          startsAt: at,
          endsAt: at + 3_500,
        };
      }),
    ]);
    const lags = [withBreaks, programsOnly, withBlack].map(({ lagsMs }) =>
      lagsMs.map(Math.round),
    );
    if (process.env.LAG_SAVE) for (const [i, r] of [withBreaks, programsOnly, withBlack].entries()) (await import("node:fs")).writeFileSync(`${process.env.LAG_SAVE}-${i}.ts`, r.capture);
    console.log(lags.map((ms) => ms.join(" ")).join("\n"));

    expect(Math.max(...(lags[0] ?? []))).toBeLessThan(MAX_LAG_MS);
    expect(Math.max(...(lags[2] ?? []))).toBeLessThan(MAX_LAG_MS);
    expect(Math.max(...(lags[1] ?? []))).toBeLessThan(MAX_PROGRAMS_LAG_MS);
    expect(Math.min(...lags.flat())).toBeGreaterThan(-MAX_LAG_MS);
    for (const { capture } of [withBreaks, programsOnly]) {
      expectContinuousCounters(capture);
      expect(longestSoundHoleMs(capture)).toBeLessThan(MAX_SOUND_HOLE_MS);
    }
    // Only clips gave anything up: every part of the show aired whole.
    expect(framesPerPart(withBreaks.capture)).toEqual(
      Array.from({ length: Math.floor(JOINS / 3) + 1 }, () => PART_FRAMES),
    );
  }, 240_000);
});
