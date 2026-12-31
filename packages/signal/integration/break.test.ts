import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MpegTsBacklogInspector } from "../src/ffmpeg/mpeg-ts/mpeg-ts-backlog-inspector.js";
import { SystemRuntime } from "../src/index.js";
import type { SelectedProgram } from "../src/testing/selected-program.js";
import {
  decodeCapture,
  groupBySize,
  type DecodedFrame,
} from "./captured-frames.js";
import {
  expectContinuousCounters,
  leastBufferedMs,
  readBuffer,
} from "./captured-packets.js";
import {
  longestSoundHoleMs,
  loudnessLufs,
  toneReturns,
} from "./captured-sound.js";
import {
  captureBroadcast,
  expectReadyAt,
  makeTonedClip,
  MAX_SOUND_HOLE_MS,
  program,
  runFfmpeg,
  videoFacts,
} from "./real-ffmpeg.js";

const FILM = { num: 24_000, den: 1_001 };
const NTSC = { num: 30_000, den: 1_001 };
const PAL = { num: 25, den: 1 };
const FPS = FILM.num / FILM.den;
/** How far ahead the next FFmpeg process starts; production uses the same. */
const PREPARE_LEAD_MS = 3_000;
/** The backlog a viewer joins with (ADR 0018), stated rather than imported. */
const BACKLOG_MS = 10_000;
/** Far enough into the show to join with the whole backlog. */
const TUNE_MS = 30_000;
/**
 * Where the show stops for its break. A tuned show cut before its encoder has
 * caught up loses its end (ADR 0018): with a break 15 s after the tune, it lost
 * 2.4 s on the reference machine beside eight busy loops.
 */
const BREAK_AT_MS = 61_000;
const SHOW_MS = 95_000;
/**
 * The most a viewer who joins near the start of a clip may run short, and the
 * longest one picture stayed at a splice in the spike's browsers.
 */
const MAX_SHORT_MS = 100;
/** What reaches a viewer in this long arrived with its tune, not at real time. */
const AT_ONCE_MS = 200;
/** Mean luma every show frame is above and every clip frame below. */
const SHOW_FLOOR = 75;
/** How far encoding may move a frame's mean luma. The show steps by more. */
const LUMA_TOLERANCE = 2;
/**
 * Steps a show through 16 brightnesses, so each frame is told from its
 * neighbours. Every 40 frames it skips five, so the order repeats only after
 * 640 frames and a show that returns a whole round out is caught too.
 */
const SHOW_LUMA = "eq=eval=frame:brightness='mod(n+5*floor(n/40),16)*0.03-0.1'";

/** Quiets a show's tone for a moment every two seconds, so its sound can be placed against its picture. */
const SHOW_SOUND = "volume=0:enable='lt(mod(t,2),0.2)'";
/** How far a show's sound may be from its picture: a frame, and what AAC blurs an edge by. */
const MAX_OUT_OF_SYNC_MS = 60;
/**
 * How many pictures at a recording's end are left out. FFmpeg sends a picture
 * before the up to three B-frames shown ahead of it, so a recording may stop
 * holding its last pictures but not one between them.
 */
const UNSETTLED_FRAMES = 5;

type FrameRate = typeof FILM;
interface MediaFile {
  path: string;
  durationMs: number;
  facts: ReturnType<typeof videoFacts>;
}

let fixtureDirectory: string;
let show: MediaFile;
let nextShow: MediaFile;
let showLuma: number[];
let nextShowLuma: number[];
/** When the show's tone returns after each quiet moment, in seconds of its file. */
let showTones: number[];
let ads: Record<"dvd" | "small" | "pal" | "hd" | "fullHd", MediaFile>;
let longAd: MediaFile;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-break-"));
  show = makeFile("show", 1920, 1080, FILM, SHOW_MS, SHOW_LUMA, SHOW_SOUND);
  nextShow = makeFile("next-show", 1280, 720, FILM, 20_000, SHOW_LUMA);
  showLuma = await readLuma(show);
  nextShowLuma = await readLuma(nextShow);
  showTones = toneReturns(await readFile(show.path));
  ads = {
    dvd: makeAd("dvd", 720, 480, NTSC, 5_000, 0.3),
    small: makeAd("small", 512, 384, FILM, 4_000, 0.4),
    pal: makeAd("pal", 640, 480, PAL, 6_000, 0.2),
    hd: makeAd("hd", 1280, 720, NTSC, 6_000, 0.35),
    fullHd: makeAd("full-hd", 1920, 1080, NTSC, 4_000, 0.25),
  };
  longAd = makeAd("long", 640, 480, NTSC, 30_000, 0.3);
}, 300_000);

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

/** Makes one toned file and records what a scan would know of it. */
function makeFile(
  name: string,
  width: number,
  height: number,
  frameRate: FrameRate,
  durationMs: number,
  filter: string,
  soundFilter = "anull",
): MediaFile {
  const path = join(fixtureDirectory, `${name}.mkv`);
  makeTonedClip(
    path,
    `testsrc=s=${width}x${height}:r=${frameRate.num}/${frameRate.den}`,
    { seconds: durationMs / 1_000 },
    ...["-vf", filter, "-af", soundFilter],
  );
  return { path, durationMs, facts: videoFacts(width, height, { frameRate }) };
}

/** Makes an ad darker than any frame of the show, and by a shade of its own. */
function makeAd(
  name: string,
  width: number,
  height: number,
  frameRate: FrameRate,
  durationMs: number,
  shade: number,
): MediaFile {
  const filter = `format=yuv420p,lutyuv=y=16+(val-16)*${shade}`;
  return makeFile(name, width, height, frameRate, durationMs, filter);
}

/** Every frame's mean luma in a show's own file, in order. */
async function readLuma({ path }: MediaFile): Promise<number[]> {
  // Decoded as the capture is, from MPEG-TS, which `decodeCapture` reads.
  const transport = `${path}.ts`;
  runFfmpeg(
    ["-y", "-i", path, "-c", "copy", transport],
    `FFmpeg could not rewrap ${path}`,
  );
  const { frames } = decodeCapture(await readFile(transport));
  return frames.map(({ brightness }) => brightness);
}

/** One stretch of a show, from `startOffsetMs` in its file. */
function segment(
  file: MediaFile,
  position: number,
  startsAt: number,
  startOffsetMs: number,
  endOffsetMs: number,
): SelectedProgram {
  return program(
    file === show ? "show" : "next",
    file.path,
    startsAt,
    endOffsetMs - startOffsetMs,
    {
      position,
      durationMs: file.durationMs,
      startOffsetMs,
      sourceFacts: file.facts,
    },
  );
}

/** A break of whole ads in the show, airing back to back from `startsAt`. */
function breakOf(
  files: readonly [MediaFile, ...MediaFile[]],
  startsAt: number,
): [SelectedProgram, ...SelectedProgram[]] {
  let at = startsAt;
  const airing = files.map(({ path, durationMs, facts }, index) => {
    const ad = program("show", path, at, durationMs, {
      position: index + 1,
      mediaItemId: `ad-${index}`,
      sourceFacts: facts,
      clip: {
        kind: "commercial",
        canvasSource: { sourceFacts: show.facts, sourceHints: null },
        programLoudnessLufs: null,
      },
    });
    at += durationMs;
    return ad;
  });
  return airing as [SelectedProgram, ...SelectedProgram[]];
}

/** How long a break of these files lasts. */
const lengthMs = (files: readonly MediaFile[]): number =>
  files.reduce((sum, { durationMs }) => sum + durationMs, 0);

/**
 * Asserts the frames are the file's own from frame `first` on, in order and none
 * missing, and answers them, each frame once. The first may show twice:
 * FFmpeg repeats it to fill the output's frame grid when an item starts between
 * two frames of its file, as a break in 23.976 fps media nearly always does.
 */
function expectFramesFrom(
  frames: readonly DecodedFrame[],
  fileLuma: readonly number[],
  first: number,
): readonly DecodedFrame[] {
  const isFrame = (frame: DecodedFrame | undefined, index: number): boolean =>
    Math.abs((frame?.brightness ?? NaN) - (fileLuma[index] ?? NaN)) <=
    LUMA_TOLERANCE;
  const own =
    isFrame(frames[0], first) && isFrame(frames[1], first)
      ? frames.slice(1)
      : frames;
  const wrong = own.flatMap((frame, index) =>
    isFrame(frame, first + index)
      ? []
      : [
          `frame ${first + index}: ${frame.brightness}, not ${fileLuma[first + index]}`,
        ],
  );
  expect(wrong).toEqual([]);
  return own;
}

/**
 * Asserts the show's sound is with its picture: its tone returns after each
 * quiet moment as the frame does that stands there in its file. `frames` are
 * the file's own from frame `first` on.
 */
function expectInSync(
  capture: Buffer,
  frames: readonly DecodedFrame[],
  first: number,
): void {
  const heard = toneReturns(capture);
  const offsetsMs = showTones.flatMap((fileS) => {
    const index = Math.floor(fileS * FPS);
    const frame = frames[index - first];
    if (frame === undefined) return [];
    const dueS = frame.atS + fileS - index / FPS;
    return [Math.min(...heard.map((atS) => Math.abs(atS - dueS) * 1_000))];
  });
  expect(offsetsMs.length).toBeGreaterThan(1);
  expect(Math.max(...offsetsMs)).toBeLessThan(MAX_OUT_OF_SYNC_MS);
}

/** Splits a break's frames where one ad's shade gives way to the next's. */
function groupByAd(frames: readonly DecodedFrame[]): DecodedFrame[][] {
  const ads: DecodedFrame[][] = [];
  for (const frame of frames) {
    const ad = ads.at(-1);
    const shade = ad?.[0]?.brightness ?? Number.NaN;
    if (Math.abs(frame.brightness - shade) <= LUMA_TOLERANCE) ad?.push(frame);
    else ads.push([frame]);
  }
  return ads;
}

/**
 * Decodes a capture that crosses splices and asserts nothing in the signal
 * shows them: counters and timestamps run on, and neither picture nor sound
 * has a hole. Leaves out the last pictures, which may not all have arrived.
 */
function decodeSeamless(capture: Buffer): DecodedFrame[] {
  expectContinuousCounters(capture);
  const { analysis, frames: received } = decodeCapture(capture);
  const frames = received.slice(0, -UNSETTLED_FRAMES);
  expect(analysis).not.toMatch(/silence_start/);
  const steps = frames
    .slice(1)
    .map(({ atS }, index) => (atS - (frames[index]?.atS ?? 0)) * 1_000);
  expect(Math.max(...steps)).toBeLessThan(MAX_SHORT_MS);
  expect(longestSoundHoleMs(capture)).toBeLessThan(MAX_SOUND_HOLE_MS);
  return frames;
}

/** Asserts every ad of a break aired whole, at the show's frame rate. */
function expectWholeAds(
  frames: readonly DecodedFrame[],
  files: readonly MediaFile[],
): void {
  const aired = groupByAd(frames).map((ad) => (ad.length / FPS) * 1_000);
  expect(aired).toHaveLength(files.length);
  for (const [index, { durationMs }] of files.entries()) {
    expect(Math.abs((aired[index] ?? 0) - durationMs)).toBeLessThan(100);
  }
}

describe("real FFmpeg break", () => {
  it("airs an HD show, a break of SD ads, and the show from the frame it left", async () => {
    const files = [ads.dvd, ads.small, ads.pal] as const;
    const resumesAt = BREAK_AT_MS + lengthMs(files);
    const { capture, chunks, arrivals, commits } = await captureBroadcast(
      (at) => [
        segment(show, 0, at, 0, BREAK_AT_MS),
        ...breakOf(files, at + BREAK_AT_MS),
        segment(show, 4, at + resumesAt, BREAK_AT_MS, SHOW_MS),
      ],
      {
        tuneOffsetMs: TUNE_MS,
        captureMs: resumesAt + 6_000,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );

    expect(commits.map(({ cursor }) => cursor)).toEqual(
      [1, 2, 3, 4].map((position) => ({
        kind: "program",
        scheduleEntryId: "show",
        position,
      })),
    );
    for (const { atMs } of commits) expectReadyAt(arrivals, atMs);
    const frames = decodeSeamless(capture);
    expect(groupBySize(frames).map(({ size }) => size)).toEqual(["1920x1080"]);

    const breaksOff = frames.findIndex((f) => f.brightness < SHOW_FLOOR);
    const returns = frames.findLastIndex((f) => f.brightness < SHOW_FLOOR) + 1;
    const joinedAt = Math.ceil(((TUNE_MS - BACKLOG_MS) / 1_000) * FPS);
    const leftAt = Math.ceil((BREAK_AT_MS / 1_000) * FPS);
    expect(
      expectFramesFrom(frames.slice(0, breaksOff), showLuma, joinedAt),
    ).toHaveLength(leftAt - joinedAt);
    expectWholeAds(frames.slice(breaksOff, returns), files);
    const resumed = frames.slice(returns);
    expect(resumed.length).toBeGreaterThan(4 * FPS);
    // As loud as it left. Checked before its sync, which takes a much quieter
    // tone for a quiet moment.
    const leftS = frames[breaksOff]?.atS ?? Number.NaN;
    const returnedS = resumed[0]?.atS ?? Number.NaN;
    const before = loudnessLufs(capture, { fromS: 0, toS: leftS - 1 });
    const after = loudnessLufs(capture, { fromS: returnedS + 1, toS: 1e6 });
    expect(Math.abs(after - before)).toBeLessThan(1);
    expectInSync(capture, expectFramesFrom(resumed, showLuma, leftAt), leftAt);

    // Delivery pauses for seconds before each splice, while the viewer plays
    // what they hold: never less in the break than as it began, which is the
    // first reading after its first commit.
    const breakAt = commits[0]?.atMs ?? Number.NaN;
    const readings = readBuffer(chunks, arrivals).filter(
      ({ atMs }) => atMs >= breakAt,
    );
    const atStart = readings[0]?.bufferedMs ?? Number.NaN;
    expect(atStart).toBeGreaterThan(BACKLOG_MS);
    expect(leastBufferedMs(readings)).toBeGreaterThan(atStart - 1_000 / FPS);
  }, 120_000);

  it("keeps one canvas through SD and HD ads after a show until a show of another size starts", async () => {
    const files = [ads.dvd, ads.hd, ads.fullHd] as const;
    const nextAt = BREAK_AT_MS + lengthMs(files);
    const { capture } = await captureBroadcast(
      (at) => [
        segment(show, 0, at, 0, BREAK_AT_MS),
        ...breakOf(files, at + BREAK_AT_MS),
        segment(nextShow, 0, at + nextAt, 0, nextShow.durationMs),
      ],
      {
        tuneOffsetMs: TUNE_MS,
        captureMs: nextAt + 5_000,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );

    const groups = groupBySize(decodeSeamless(capture));
    expect(groups.map(({ size }) => size)).toEqual(["1920x1080", "1280x720"]);
    const [first, second] = groups.map(({ frames }) => frames);
    expectWholeAds(
      (first ?? []).filter(({ brightness }) => brightness < SHOW_FLOOR),
      files,
    );
    expect(second?.length).toBeGreaterThan(3 * FPS);
    expectFramesFrom(second ?? [], nextShowLuma, 0);
  }, 120_000);

  it("never leaves a viewer who tunes in 1 s into a clip short", async () => {
    // The first 15 s of the long ad, as a clip of that length.
    const files = [{ ...longAd, durationMs: 15_000 }, ads.small] as const;
    const resumesAt = lengthMs(files);
    const { capture, chunks, arrivals } = await captureBroadcast(
      (at) => [
        ...breakOf(files, at),
        segment(show, 3, at + resumesAt, BREAK_AT_MS, SHOW_MS),
      ],
      {
        tuneOffsetMs: 1_000,
        captureMs: resumesAt + 6_000,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );

    const frames = decodeSeamless(capture);
    const returns = frames.findIndex((f) => f.brightness >= SHOW_FLOOR);
    const leftAt = Math.ceil((BREAK_AT_MS / 1_000) * FPS);
    expectFramesFrom(frames.slice(returns), showLuma, leftAt);
    expect(
      leastBufferedMs(readBuffer(chunks, arrivals)),
    ).toBeGreaterThanOrEqual(-MAX_SHORT_MS);
  }, 90_000);

  it("gives a viewer who tunes in 12 s into a 30 s clip the whole backlog at once", async () => {
    const resumesAt = longAd.durationMs;
    const { capture, chunks, arrivals, receivedWithin } =
      await captureBroadcast(
        (at) => [
          ...breakOf([longAd], at),
          segment(show, 2, at + resumesAt, BREAK_AT_MS, SHOW_MS),
        ],
        {
          tuneOffsetMs: 12_000,
          captureMs: resumesAt + 5_000,
          prepareLeadMs: PREPARE_LEAD_MS,
        },
      );

    // One keyframe a second and the one it starts on, as the tune's hold counts.
    const hasBacklogAtOnce = new MpegTsBacklogInspector(
      BACKLOG_MS / 1_000 + 1,
      new SystemRuntime(),
      Number.MAX_SAFE_INTEGER,
    ).observe(receivedWithin(AT_ONCE_MS));
    expect(hasBacklogAtOnce).toBe(true);
    expect(groupBySize(decodeSeamless(capture))).toHaveLength(1);
    expect(leastBufferedMs(readBuffer(chunks, arrivals))).toBeGreaterThan(
      BACKLOG_MS - 1_000,
    );
  }, 90_000);
});
