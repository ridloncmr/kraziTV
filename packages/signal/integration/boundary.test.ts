import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { decodeCapture, groupBySize } from "./captured-frames.js";
import { longestSoundHoleMs } from "./captured-sound.js";
import {
  captureBroadcast,
  expectNoDeliveryPause,
  makeTonedClip,
  MAX_SOUND_HOLE_MS,
  program,
  runFfmpeg,
  videoFacts,
} from "./real-ffmpeg.js";

const FPS = 30;
/** Each program that ends at a boundary airs its whole file. */
const AIRTIME_MS = 6_000;
/** The last program outlasts the capture. */
const LAST_MS = 10_000;
/** How far ahead the next FFmpeg process starts; production uses the same. */
const PREPARE_LEAD_MS = 3_000;
/** Long enough past the last boundary to see the last program delivered live. */
const CAPTURE_MS = 2 * AIRTIME_MS + 4_000;

let fixtureDirectory: string;
let smallPath: string;
let largePath: string;
let lastPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-boundary-"));
  // Toned programs, so silence can only mean a hole in the signal, and a new
  // picture size at each boundary, which says whose frames the viewer holds.
  const whole = { seconds: AIRTIME_MS / 1_000 };
  smallPath = join(fixtureDirectory, "small.mkv");
  makeTonedClip(smallPath, `testsrc=s=320x240:r=${FPS}`, whole);
  largePath = join(fixtureDirectory, "large.mkv");
  makeTonedClip(largePath, `testsrc=s=640x480:r=${FPS}`, whole);
  lastPath = join(fixtureDirectory, "last.mkv");
  makeTonedClip(lastPath, `color=c=blue:s=320x240:r=${FPS}`, {
    seconds: LAST_MS / 1_000,
    frequency: 660,
  });
});

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

describe("real FFmpeg boundary", () => {
  it("crosses boundaries known a lead ahead with each program sent whole before its end", async () => {
    const small = { sourceFacts: videoFacts(320, 240) };
    const large = { sourceFacts: videoFacts(640, 480) };
    const { startsAt, capture, arrivals, receivedWithin, commits } =
      await captureBroadcast(
        (at) => [
          program("first", smallPath, at, AIRTIME_MS, small),
          program("second", largePath, at + AIRTIME_MS, AIRTIME_MS, large),
          program("last", lastPath, at + 2 * AIRTIME_MS, LAST_MS, small),
        ],
        { captureMs: CAPTURE_MS, prepareLeadMs: PREPARE_LEAD_MS },
      );

    expect(commits.map((commit) => commit.cursor)).toEqual([
      { kind: "program", scheduleEntryId: "second", position: 0 },
      { kind: "program", scheduleEntryId: "last", position: 0 },
    ]);
    for (const [index, { atMs }] of commits.entries()) {
      const boundaryAt = startsAt + (index + 1) * AIRTIME_MS;
      expect(Math.abs(atMs - boundaryAt)).toBeLessThan(1_000);
      expectNoDeliveryPause(arrivals, boundaryAt);
    }

    // Delivery pauses for seconds before the end of a prepared program, which
    // is read ahead (ADR 0016). That freezes nobody only if the viewer holds
    // the program to its last frame by then. It is checked on the second
    // program, because the first one of a session is read ahead by less.
    const committedAt = commits[1]?.atMs ?? Number.NaN;
    const beforeCommit = receivedWithin(
      committedAt - 1 - (arrivals[0] ?? Number.NaN),
    );
    const newest = groupBySize(decodeCapture(beforeCommit).frames).at(-1);
    expect(newest?.size).toBe("640x480");
    const missingMs = AIRTIME_MS - ((newest?.frames.length ?? 0) / FPS) * 1_000;
    // Within a frame, as programs may end on either side of their last one.
    expect(missingMs).toBeLessThan(50);

    // Tone on both sides of each boundary: the timeline has no hole, and the
    // splice left no corrupt frame.
    expect(decodeCapture(capture).analysis).not.toMatch(/silence_start/);
    // Nor does the sound skip, whether a process ended just before its
    // boundary or was cut by it.
    expect(longestSoundHoleMs(capture)).toBeLessThan(MAX_SOUND_HOLE_MS);
  }, 45_000);
});
