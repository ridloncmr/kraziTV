import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MPEG_TS_PACKET_BYTES } from "../src/ffmpeg/mpeg-ts/mpeg-ts-packet-run.js";
import { MpegTsTimestamps } from "../src/ffmpeg/mpeg-ts/mpeg-ts-timestamps.js";
import { decodeCapture, groupBySize } from "./captured-frames.js";
import { longestSoundHoleMs } from "./captured-sound.js";
import {
  captureBroadcast,
  childrenMatching,
  expectReadyAt,
  makeTonedClip,
  program,
  runFfmpeg,
  signalFfmpegFor,
  videoFacts,
  wait,
} from "./real-ffmpeg.js";

const SHOW_MS = 24_000;
const TUNE_OFFSET_MS = 6_000;
const CRASH_AT_MS = 12_000;
/** The show's picture brightens by this much a second, so a frame tells its time. */
const LUMA_PER_SECOND = 8;
/** Past its first seconds the show is brighter than the black card. */
const DARK_START_S = 4;
const DARKEST_SHOW = 40;
/**
 * The most a crash may take from what the viewer has in hand: a cold start of
 * the card or the show, whichever is sooner, on a busy machine.
 */
const MOST_TAKEN_MS = 3_000;
/** Long enough for a restart to air ten seconds and crash again. */
const FILM_MS = 40_000;
/** Slower than the show's, so forty seconds still fit in a picture's range. */
const FILM_LUMA_PER_SECOND = 5;
/** What the card's drawtext filter writes, which names its process. */
const CARD_MARKER = "Programming offline";

let fixtureDirectory: string;
let showPath: string;
let filmPath: string;
let fullPath: string;
let nextPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-crashed-ffmpeg-"));
  showPath = join(fixtureDirectory, "show.mkv");
  makeBrighteningClip(showPath, SHOW_MS, LUMA_PER_SECOND);
  filmPath = join(fixtureDirectory, "film.mkv");
  makeBrighteningClip(filmPath, FILM_MS, FILM_LUMA_PER_SECOND);
  fullPath = join(fixtureDirectory, "full.mkv");
  makeBrighteningClip(fullPath, FILM_MS, FILM_LUMA_PER_SECOND, "1920x1080");
  nextPath = join(fixtureDirectory, "next.mkv");
  makeTonedClip(nextPath, "testsrc=s=320x240:r=30", { seconds: 10 });
}, 120_000);

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

/** The most frames one crash may leave out of the picture. */
const MOST_FRAMES_LOST = 15;
/** The longest hole one crash may leave in the sound. */
const MOST_SOUND_LOST_MS = 600;

/**
 * The most frames missing at one place in a picture at 30 fps. A restart begins
 * where the longer of picture and sound had got to, so what the other is short
 * of shows as a hole of its own.
 */
function mostFramesLost(frames: readonly { atS: number }[]): number {
  const steps = frames
    .slice(1)
    .map(({ atS }, index) => atS - (frames[index]?.atS ?? 0));
  return Math.round(Math.max(...steps) * 30) - 1;
}

/** Makes a clip whose picture brightens steadily, so a frame tells its time. */
function makeBrighteningClip(
  path: string,
  durationMs: number,
  lumaPerSecond: number,
  size = "640x360",
): void {
  // Brightened small, because that filter is slow, and then scaled.
  makeTonedClip(
    path,
    "color=c=black:s=64x36:r=30",
    { seconds: durationMs / 1_000 },
    "-vf",
    `geq=lum='16+${lumaPerSecond}*T':cb=128:cr=128,scale=${size}`,
  );
}

/** Crashes the one FFmpeg airing `path`, once there is one, and answers when. */
async function crashNext(path: string): Promise<number> {
  const deadline = Date.now() + 5_000;
  while (childrenMatching(path).length === 0) {
    if (Date.now() > deadline) throw new Error(`No FFmpeg airs ${path}`);
    await wait(20);
  }
  signalFfmpegFor(path, "SIGSEGV");
  return Date.now();
}

/** How much time a capture's picture and sound cover. */
function mediaMs(capture: Buffer): number {
  const timeline = new MpegTsTimestamps({ write: () => undefined });
  // A copy, because it is rewritten in place.
  timeline.write(
    Buffer.from(
      capture.subarray(
        0,
        capture.length - (capture.length % MPEG_TS_PACKET_BYTES),
      ),
    ),
  );
  return timeline.endMs;
}

describe("real FFmpeg crashed on the air", () => {
  it("brings the show back from where the viewer was, with next to nothing of it lost, and nothing repeated or late", async () => {
    const capturing = captureBroadcast(
      (at) => [
        program("show", showPath, at, SHOW_MS, {
          sourceFacts: videoFacts(640, 360),
        }),
        program("next", nextPath, at + SHOW_MS, 10_000, {
          sourceFacts: videoFacts(320, 240),
        }),
      ],
      {
        tuneOffsetMs: TUNE_OFFSET_MS,
        captureMs: SHOW_MS + 3_000,
        prepareLeadMs: 3_000,
      },
    );
    await wait(CRASH_AT_MS - TUNE_OFFSET_MS);
    if (process.platform === "linux") {
      // One byte: the system writes no core file, which would hold up its exit.
      const [pid] = childrenMatching(showPath);
      const limits = await readFile(`/proc/${pid}/limits`, "utf8");
      expect(limits).toMatch(/^Max core file size +1 /m);
    }
    signalFfmpegFor(showPath, "SIGSEGV");
    const crashedAt = Date.now();
    const { startsAt, capture, arrivals, receivedWithin, commits } =
      await capturing;

    const firstAt = arrivals[0] ?? 0;
    // What a player that started on its first bytes has left at each instant.
    const inHand = (from: number, to: number) =>
      Array.from({ length: Math.floor((to - from) / 100) }, (_, index) => {
        const elapsedMs = from + index * 100 - firstAt;
        return mediaMs(receivedWithin(elapsedMs)) - elapsedMs;
      });
    const before = Math.min(...inHand(crashedAt - 1_000, crashedAt));
    const least = Math.min(...inHand(crashedAt, crashedAt + 6_000));
    const boundaryAt = startsAt + SHOW_MS;
    const after = Math.min(...inHand(boundaryAt + 500, boundaryAt + 2_000));

    const { frames } = decodeCapture(capture);
    // Tuned six seconds in, the viewer has the show from its first frame.
    const shown = groupBySize(frames)[0]?.frames ?? [];
    const showFrom = shown[0]?.atS ?? 0;
    const played = shown.filter(
      ({ atS, brightness }) =>
        brightness >= DARKEST_SHOW || atS - showFrom < DARK_START_S,
    );
    const cardMs = ((shown.length - played.length) / 30) * 1_000;
    const airedMs = (shown.length / 30) * 1_000;
    const framesLost = mostFramesLost(shown);
    const soundLostMs = longestSoundHoleMs(capture);
    console.info("[crash]", {
      ...{ before, least, after, cardMs, airedMs },
      ...{ framesLost, soundLostMs },
    });
    expect(framesLost).toBeLessThan(MOST_FRAMES_LOST);
    expect(soundLostMs).toBeLessThan(MOST_SOUND_LOST_MS);

    expect(before - least).toBeLessThan(MOST_TAKEN_MS);
    // A card that beat the show to its first output stays in the timeline.
    expect(cardMs).toBeLessThan(MOST_TAKEN_MS);
    expect(Math.abs(airedMs - cardMs - SHOW_MS)).toBeLessThan(500);
    // It goes on from the picture it stopped at: no step back, and none ahead.
    const steps = played
      .slice(1)
      .map(
        ({ brightness }, index) =>
          brightness - (played[index]?.brightness ?? 0),
      );
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(-1);
    expect(Math.max(...steps)).toBeLessThanOrEqual(LUMA_PER_SECOND / 2);
    expect(commits.map(({ cursor }) => cursor)).toEqual([
      { kind: "program", scheduleEntryId: "next", position: 0 },
    ]);
    expectReadyAt(arrivals, boundaryAt);
  }, 60_000);

  it("brings a film back after each of several crashes, two of them close together", async () => {
    const capturing = captureBroadcast(
      (at) => [
        program("film", filmPath, at, FILM_MS, {
          sourceFacts: videoFacts(640, 360),
        }),
        program("next", nextPath, at + FILM_MS, 10_000, {
          sourceFacts: videoFacts(320, 240),
        }),
      ],
      {
        tuneOffsetMs: TUNE_OFFSET_MS,
        captureMs: FILM_MS + 3_000,
        prepareLeadMs: 3_000,
      },
    );
    let at = TUNE_OFFSET_MS;
    for (const crashAt of [10_000, 14_000, 28_000]) {
      await wait(crashAt - at);
      at = crashAt;
      await crashNext(filmPath);
    }
    const { startsAt, capture, arrivals } = await capturing;

    const { frames } = decodeCapture(capture);
    const shown = groupBySize(frames)[0]?.frames ?? [];
    const showFrom = shown[0]?.atS ?? 0;
    const played = shown.filter(
      ({ atS, brightness }) =>
        brightness >= DARKEST_SHOW || atS - showFrom < DARK_START_S + 1,
    );
    const cardMs = ((shown.length - played.length) / 30) * 1_000;
    const airedMs = (shown.length / 30) * 1_000;
    const steps = played
      .slice(1)
      .map(
        ({ brightness }, index) =>
          brightness - (played[index]?.brightness ?? 0),
      );
    const lastBrightness = played.at(-1)?.brightness ?? 0;
    const framesLost = mostFramesLost(shown);
    const soundLostMs = longestSoundHoleMs(capture);
    console.info("[crashes]", {
      ...{ cardMs, airedMs, lastBrightness },
      ...{ framesLost, soundLostMs },
    });
    expect(framesLost).toBeLessThan(MOST_FRAMES_LOST);
    expect(soundLostMs).toBeLessThan(MOST_SOUND_LOST_MS);

    // Each restart takes back what the card before it took, so only the last
    // one's time, at most, is left over.
    expect(Math.abs(airedMs - FILM_MS)).toBeLessThan(MOST_TAKEN_MS);
    expect(cardMs).toBeLessThan(3 * MOST_TAKEN_MS);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(-1);
    expect(Math.max(...steps)).toBeLessThanOrEqual(
      (FILM_LUMA_PER_SECOND * MOST_TAKEN_MS) / 1_000,
    );
    // It played on to its end.
    expect(lastBrightness).toBeGreaterThan(
      16 + FILM_LUMA_PER_SECOND * (FILM_MS / 1_000 - 3),
    );
    expectReadyAt(arrivals, startsAt + FILM_MS);
  }, 90_000);

  it("leaves the card on for a show that crashes each time it comes back, and airs the next on time", async () => {
    const capturing = captureBroadcast(
      (at) => [
        program("show", showPath, at, SHOW_MS),
        program("next", nextPath, at + SHOW_MS, 10_000),
      ],
      {
        tuneOffsetMs: TUNE_OFFSET_MS,
        captureMs: SHOW_MS + 3_000,
        prepareLeadMs: 3_000,
      },
    );
    await wait(3_000);
    for (let crash = 0; crash < 3; crash += 1) {
      await crashNext(showPath);
      await wait(1_000);
    }

    expect(childrenMatching(showPath)).toEqual([]);
    expect(childrenMatching(CARD_MARKER)).toHaveLength(1);
    const { startsAt, arrivals, commits } = await capturing;
    expect(commits.map(({ cursor }) => cursor)).toEqual([
      { kind: "program", scheduleEntryId: "next", position: 0 },
    ]);
    expectReadyAt(arrivals, startsAt + SHOW_MS);
  }, 60_000);
});

describe("real FFmpeg crashed while held for its boundary", () => {
  it.each([
    { beforeMs: 2_000, lateMs: 100 },
    { beforeMs: 200, lateMs: MOST_TAKEN_MS },
  ])(
    "airs the whole show without a card after a crash $beforeMs ms before it",
    async ({ beforeMs, lateMs }) => {
      const firstMs = 10_000;
      const capturing = captureBroadcast(
        (at) => [
          program("first", nextPath, at, firstMs, {
            sourceFacts: videoFacts(320, 240),
          }),
          program("show", showPath, at + firstMs, SHOW_MS, {
            sourceFacts: videoFacts(640, 360),
          }),
        ],
        { captureMs: firstMs + 12_000, prepareLeadMs: 3_000 },
      );
      await wait(firstMs - beforeMs);
      await crashNext(showPath);
      await wait(beforeMs + 1_000);
      expect(childrenMatching(CARD_MARKER)).toEqual([]);
      const { startsAt, capture, arrivals } = await capturing;

      const boundaryAt = startsAt + firstMs;
      const openedAt = arrivals.find((at) => at >= boundaryAt) ?? Infinity;
      const { frames } = decodeCapture(capture);
      const [, show] = groupBySize(frames);
      const last = show?.frames.at(-1)?.brightness ?? 0;
      const airedS = (show?.frames.length ?? 0) / 30;
      console.info("[held crash]", {
        beforeMs,
        lateMs: openedAt - boundaryAt,
        airedS,
      });

      expect(openedAt - boundaryAt).toBeLessThan(lateMs);
      expect(show?.size).toBe("640x360");
      // From its first frame, brightening as its own clock does.
      expect(show?.frames[0]?.brightness).toBeLessThanOrEqual(17);
      expect(Math.abs(last - (16 + LUMA_PER_SECOND * airedS))).toBeLessThan(
        LUMA_PER_SECOND,
      );
      expect(airedS).toBeGreaterThan(8);
    },
    60_000,
  );
});

describe("real FFmpeg crashed while a tune waits for it", () => {
  it.each([
    { height: 360, crashAfterMs: 450 },
    { height: 1080, crashAfterMs: 1_200 },
  ])(
    "airs each moment of the program once at $height lines, and none of it late",
    async ({ height, crashAfterMs }) => {
      const width = (height * 16) / 9;
      const path = height === 360 ? filmPath : fullPath;
      const tuneOffsetMs = 15_000;
      const leftMs = 10_000;
      const backlogMs = 10_000;
      const capturing = captureBroadcast(
        (at) => [
          program("film", path, at, tuneOffsetMs + leftMs, {
            sourceFacts: videoFacts(width, height),
          }),
          program("next", nextPath, at + tuneOffsetMs + leftMs, 10_000, {
            sourceFacts: videoFacts(320, 240),
          }),
        ],
        {
          tuneOffsetMs,
          captureMs: tuneOffsetMs + leftMs + 3_000,
          prepareLeadMs: 3_000,
        },
      );
      // Counted from its start, which a busy test process may see late.
      while (childrenMatching(path).length === 0) await wait(10);
      await wait(crashAfterMs);
      const crashedAt = await crashNext(path);
      const { startsAt, capture, arrivals } = await capturing;

      const { frames } = decodeCapture(capture);
      const [film] = groupBySize(frames);
      const shown = film?.frames ?? [];
      const airedMs = (shown.length / 30) * 1_000;
      const steps = shown
        .slice(1)
        .map(
          ({ brightness }, index) =>
            brightness - (shown[index]?.brightness ?? 0),
        );
      console.info("[tune crash]", {
        ...{ height, airedMs, framesLost: mostFramesLost(shown) },
        answeredMs: (arrivals[0] ?? 0) - (startsAt + tuneOffsetMs),
        soundLostMs: longestSoundHoleMs(capture),
      });

      // The tune was still waiting, or this would be a crash on the air.
      expect(arrivals[0]).toBeGreaterThan(crashedAt);
      expect(film?.size).toBe(`${width}x${height}`);
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(-1);
      expect(Math.max(...steps)).toBeLessThanOrEqual(FILM_LUMA_PER_SECOND / 2);
      expect(Math.abs(airedMs - backlogMs - leftMs)).toBeLessThan(500);
      expectReadyAt(arrivals, startsAt + tuneOffsetMs + leftMs);
    },
    60_000,
  );
});
