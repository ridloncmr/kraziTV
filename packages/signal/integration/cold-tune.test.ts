import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { INITIAL_HOLD_LIMIT_MS } from "../src/ffmpeg/join-backlog.js";
import { MpegTsBacklogInspector } from "../src/ffmpeg/mpeg-ts/mpeg-ts-backlog-inspector.js";
import { SystemRuntime } from "../src/index.js";
import { decodeCapture, groupBySize } from "./captured-frames.js";
import {
  captureBroadcast,
  DECODE_CLOCK,
  makeTonedClip,
  program,
  runFfmpeg,
  videoFacts,
} from "./real-ffmpeg.js";

const FILM = { num: 24_000, den: 1_001 };
const FPS = FILM.num / FILM.den;
/** The backlog a viewer joins with (ADR 0018), stated rather than imported. */
const BACKLOG_MS = 10_000;
/** How far ahead the next FFmpeg process starts; production uses the same. */
const PREPARE_LEAD_MS = 3_000;
/** Too short for the next FFmpeg process to start in, as in a recovery. */
const NO_LEAD_MS = 50;
/** Every item airs this long unless a case says otherwise, from longer media. */
const AIRTIME_MS = 8_000;
/**
 * A tune this close to a boundary answers about two seconds before it on the
 * reference machine, while the backlog is still being encoded. An item harder
 * to encode than this film, such as 1080p60, still loses its end (ADR 0018).
 */
const SOON_MS = 4_000;
/** How much film is timed to learn the machine's speed. */
const TIMED_FILM_MS = BACKLOG_MS + SOON_MS;
/**
 * The slowest encoding, in times real time, that still meets a case's own
 * boundary. The reference machine measured about 6 when quiet, 3.4 to 4.1 with
 * other work running, and 1.5 to 2.8 beside twelve busy loops. The nearest
 * boundary was already missed at 3.8.
 */
const FAST_ENOUGH = 3.2;
const FAST_ENOUGH_FOR_SOON = 3.9;
/**
 * Where a machine slower than its case needs gets its first boundary instead:
 * late enough to encode the backlog and catch up at 1.3 times real time. It
 * hides no lost read-ahead, which FFmpeg never makes up for however late the
 * boundary is. An item joined at its start encodes at a slower preset than the
 * timing, so beside 24 busy loops it can still fall behind there.
 */
const CAUGHT_UP_MS = 40_000;
/** What reaches a viewer in this long arrived with its tune, not at real time. */
const AT_ONCE_MS = 200;
const MEDIA_MS = 60_000;

let fixtureDirectory: string;
let fullPath: string;
let smallPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-cold-tune-"));
  // Two sizes, so the picture's size says which item a frame came from.
  const clip = { seconds: MEDIA_MS / 1_000 };
  fullPath = join(fixtureDirectory, "full.mkv");
  makeTonedClip(fullPath, "testsrc=s=1920x1080:r=24000/1001", clip);
  smallPath = join(fixtureDirectory, "small.mkv");
  makeTonedClip(smallPath, "testsrc=s=1280x720:r=24000/1001", clip);
}, 300_000);

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

/**
 * How many times faster than it plays this machine encodes the film right now.
 * Plain x264 at the preset a cold tune uses and nothing else of kraziTV's, so a
 * product that got slower is never taken for a machine that did.
 */
function filmSpeed(): number {
  const startedAt = performance.now();
  runFfmpeg(
    [
      ...["-t", `${TIMED_FILM_MS / 1_000}`, "-i", fullPath, "-an"],
      ...["-c:v", "libx264", "-preset", "veryfast"],
      ...[...DECODE_CLOCK, "-f", "null", "-"],
    ],
    "FFmpeg could not time the film",
  );
  return TIMED_FILM_MS / (performance.now() - startedAt);
}

/**
 * Airs a full-size, a small, and a full-size item, the first tuned
 * `tuneOffsetMs` in with `leftMs` to go. Answers how much the viewer lost of the
 * two that end at a boundary, how long the tune took, and whether it came with
 * its backlog.
 */
async function airToViewer(
  tuneOffsetMs: number,
  leftMs: number,
  prepareLeadMs: number,
) {
  const airing = (path: string, width: number, height: number) =>
    [
      path,
      { sourceFacts: videoFacts(width, height, { frameRate: FILM }) },
    ] as const;
  const [full, fullFacts] = airing(fullPath, 1920, 1080);
  const [small, smallFacts] = airing(smallPath, 1280, 720);
  const firstMs = tuneOffsetMs + leftMs;
  const { startsAt, capture, arrivals, receivedWithin } =
    await captureBroadcast(
      (at) => [
        program("first", full, at, MEDIA_MS, {
          ...fullFacts,
          endsAt: at + firstMs,
        }),
        program("second", small, at + firstMs, MEDIA_MS, {
          ...smallFacts,
          endsAt: at + firstMs + AIRTIME_MS,
        }),
        program("third", full, at + firstMs + AIRTIME_MS, MEDIA_MS, fullFacts),
      ],
      {
        tuneOffsetMs,
        captureMs: firstMs + AIRTIME_MS + 3_000,
        prepareLeadMs,
      },
    );
  const groups = groupBySize(decodeCapture(capture).frames);
  expect(groups.map(({ size }) => size)).toEqual([
    "1920x1080",
    "1280x720",
    "1920x1080",
  ]);
  const lengthMs = (frames: readonly unknown[]) =>
    Math.round((frames.length / FPS) * 1_000);
  const [first = 0, second = 0] = groups.map(({ frames }) => lengthMs(frames));
  const backlogMs = Math.min(tuneOffsetMs, BACKLOG_MS);
  // One keyframe a second and the one it starts on, as the tune's hold counts.
  const hasBacklogAtOnce = new MpegTsBacklogInspector(
    backlogMs / 1_000 + 1,
    new SystemRuntime(),
    Number.MAX_SAFE_INTEGER,
  ).observe(receivedWithin(AT_ONCE_MS));
  return {
    lossesMs: [backlogMs + leftMs - first, AIRTIME_MS - second],
    tuneMs: (arrivals[0] ?? Infinity) - startsAt - tuneOffsetMs,
    hasBacklogAtOnce,
  };
}

describe("real FFmpeg cold tune", () => {
  it.each([
    {
      name: "joined with a full backlog",
      tuneOffsetMs: 15_000,
      leftMs: AIRTIME_MS,
      minSpeed: FAST_ENOUGH,
      prepareLeadMs: PREPARE_LEAD_MS,
    },
    {
      name: "joined with a boundary soon after the tune answers",
      tuneOffsetMs: 15_000,
      leftMs: SOON_MS,
      minSpeed: FAST_ENOUGH_FOR_SOON,
      prepareLeadMs: PREPARE_LEAD_MS,
    },
    {
      name: "joined at its start, with nothing to bank",
      tuneOffsetMs: 0,
      leftMs: AIRTIME_MS,
      minSpeed: FAST_ENOUGH,
      prepareLeadMs: PREPARE_LEAD_MS,
    },
    {
      name: "followed by one started too late to prepare",
      tuneOffsetMs: 15_000,
      leftMs: AIRTIME_MS,
      minSpeed: FAST_ENOUGH,
      prepareLeadMs: NO_LEAD_MS,
    },
  ])(
    "airs an item in full before the first boundary: $name",
    async ({ tuneOffsetMs, leftMs, minSpeed, prepareLeadMs }) => {
      const backlogMs = Math.min(tuneOffsetMs, BACKLOG_MS);
      for (let airing = 1; ; airing += 1) {
        const speed = filmSpeed();
        const boundaryMs = speed < minSpeed ? CAUGHT_UP_MS : leftMs;
        if (boundaryMs !== leftMs) {
          console.warn(
            `encodes this film at ${speed.toFixed(1)}x, too slow for a boundary at ${leftMs} ms: airing one at ${boundaryMs} ms`,
          );
        }
        const { lossesMs, tuneMs, hasBacklogAtOnce } = await airToViewer(
          tuneOffsetMs,
          boundaryMs,
          prepareLeadMs,
        );
        // The first viewer's tune answers with the whole backlog, unless it
        // reached the limit on holding one (ADR 0018). Only a tune beside the
        // late boundary can: the others' boundaries come before the limit.
        const tune = `a tune that took ${tuneMs} ms came without its whole backlog, on a machine encoding this film at ${speed.toFixed(1)}x`;
        if (tuneMs < INITIAL_HOLD_LIMIT_MS) {
          expect(hasBacklogAtOnce, tune).toBe(true);
        } else if (!hasBacklogAtOnce) {
          console.warn(`${tune}: it reached the limit on holding a tune`);
        }
        // Within a frame of the media each was due to show, and none past it.
        if (lossesMs.every((ms) => Math.abs(ms) <= 50)) return;
        // Load comes and goes, and can put a process that caught up behind
        // again. A tune slower than the quickest on a quiet machine may show
        // it, and earns one more airing, timed afresh and held to the same
        // limits. A read-ahead lost whole loses the end of every airing.
        const mayBeBusy = tuneMs > 1_000 + backlogMs / 5;
        const report = `lost ${lossesMs.join(" and ")} ms of the first two programs, with the first boundary ${boundaryMs} ms after a tune that took ${tuneMs} ms, on a machine encoding this film at ${speed.toFixed(1)}x`;
        if (airing > 1 || !mayBeBusy) {
          expect.fail(
            `${report}: ${speed < minSpeed ? "a machine this slow can cause this by itself" : "fast enough when timed, but load may have arrived since"}. If a machine that stays fast loses it too, the cause is kraziTV's or FFmpeg's: for example too little read ahead, encoding slower than plain x264, or a next item started or committed late`,
          );
        }
        console.warn(`${report}: the tune was slow, so airing it again`);
      }
    },
    240_000,
  );
});
