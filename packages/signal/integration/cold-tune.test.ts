import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MpegTsBacklogInspector } from "../src/ffmpeg/mpeg-ts/mpeg-ts-backlog-inspector.js";
import { SystemRuntime } from "../src/index.js";
import { decodeCapture, groupBySize } from "./captured-frames.js";
import {
  captureBroadcast,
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
/** What reaches a viewer in this long arrived with its tune, not at real time. */
const AT_ONCE_MS = 200;
const MEDIA_MS = 30_000;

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
}, 120_000);

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

/**
 * Airs a full-size, a small, and a full-size item, the first tuned
 * `tuneOffsetMs` in with `leftMs` to go, and answers how long the viewer saw
 * the two that end at a boundary, and whether the tune came with its backlog.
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
  const { capture, receivedWithin } = await captureBroadcast(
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
  // One keyframe a second and the one it starts on, as the tune's hold counts.
  const backlogS = Math.min(tuneOffsetMs, BACKLOG_MS) / 1_000;
  const hasBacklogAtOnce = new MpegTsBacklogInspector(
    backlogS + 1,
    new SystemRuntime(),
    Number.MAX_SAFE_INTEGER,
  ).observe(receivedWithin(AT_ONCE_MS));
  return { first, second, hasBacklogAtOnce };
}

describe("real FFmpeg cold tune", () => {
  it.each([
    {
      name: "joined with a full backlog",
      tuneOffsetMs: 15_000,
      leftMs: AIRTIME_MS,
      prepareLeadMs: PREPARE_LEAD_MS,
    },
    {
      name: "joined with a boundary soon after the tune answers",
      tuneOffsetMs: 15_000,
      leftMs: SOON_MS,
      prepareLeadMs: PREPARE_LEAD_MS,
    },
    {
      name: "joined at its start, with nothing to bank",
      tuneOffsetMs: 0,
      leftMs: AIRTIME_MS,
      prepareLeadMs: PREPARE_LEAD_MS,
    },
    {
      name: "followed by one started too late to prepare",
      tuneOffsetMs: 15_000,
      leftMs: AIRTIME_MS,
      prepareLeadMs: NO_LEAD_MS,
    },
  ])(
    "airs an item in full before the first boundary: $name",
    async ({ tuneOffsetMs, leftMs, prepareLeadMs }) => {
      const { first, second, hasBacklogAtOnce } = await airToViewer(
        tuneOffsetMs,
        leftMs,
        prepareLeadMs,
      );
      const firstMs = Math.min(tuneOffsetMs, BACKLOG_MS) + leftMs;
      // Within a frame of the media it was due to show, and none past it.
      expect(Math.abs(first - firstMs)).toBeLessThanOrEqual(50);
      expect(Math.abs(second - AIRTIME_MS)).toBeLessThanOrEqual(50);
      // The first viewer's tune still answers with the whole backlog.
      expect(hasBacklogAtOnce).toBe(true);
    },
    60_000,
  );
});
