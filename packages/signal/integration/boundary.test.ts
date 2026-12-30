import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { decodeCapture } from "./captured-frames.js";
import { longestSoundHoleMs } from "./captured-sound.js";
import { leastInHandMs } from "./media-in-hand.js";
import {
  captureBroadcast,
  expectNoDeliveryPause,
  makeTonedClip,
  MAX_SOUND_HOLE_MS,
  program,
  runFfmpeg,
} from "./real-ffmpeg.js";

const FIRST_MS = 6_000;
const SECOND_MS = 10_000;
/** How far ahead the next FFmpeg process starts; production uses the same. */
const PREPARE_LEAD_MS = 3_000;
/** Long enough past the boundary to see the second program delivered live. */
const CAPTURE_MS = FIRST_MS + 4_000;

let fixtureDirectory: string;
let firstPath: string;
let secondPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-boundary-"));
  // Two toned programs, so silence can only mean a hole in the signal.
  firstPath = join(fixtureDirectory, "first.mkv");
  makeTonedClip(firstPath, "testsrc=s=320x240:r=30", { seconds: 6 });
  secondPath = join(fixtureDirectory, "second.mkv");
  makeTonedClip(secondPath, "color=c=blue:s=320x240:r=30", {
    seconds: 10,
    frequency: 660,
  });
});

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

describe("real FFmpeg boundary", () => {
  it("crosses a boundary known a lead ahead without pausing delivery", async () => {
    const { startsAt, capture, chunks, arrivals, commits } =
      await captureBroadcast(
        (at) => [
          program("first", firstPath, at, FIRST_MS),
          program("second", secondPath, at + FIRST_MS, SECOND_MS),
        ],
        { captureMs: CAPTURE_MS, prepareLeadMs: PREPARE_LEAD_MS },
      );
    const boundaryAt = startsAt + FIRST_MS;

    expect(commits.map((commit) => commit.cursor)).toEqual([
      { kind: "program", scheduleEntryId: "second" },
    ]);
    const committedAt = commits[0]?.atMs ?? Number.NaN;
    expect(Math.abs(committedAt - boundaryAt)).toBeLessThan(1_000);
    expectNoDeliveryPause(arrivals, boundaryAt);
    // Delivery does pause before the boundary, because the first program was
    // read ahead and finishes early. This viewer tuned at the start of a program
    // and has no backlog, and must still have something to play throughout.
    expect(
      leastInHandMs(
        chunks,
        arrivals,
        boundaryAt - PREPARE_LEAD_MS,
        boundaryAt + 3_000,
      ),
    ).toBeGreaterThan(0);

    // Tone on both sides of the boundary: the timeline has no hole, and the
    // splice left no corrupt frame.
    expect(decodeCapture(capture).analysis).not.toMatch(/silence_start/);
    // Nor does the sound skip, whether the first process ended just before the
    // boundary or was cut by it.
    expect(longestSoundHoleMs(capture)).toBeLessThan(MAX_SOUND_HOLE_MS);
  }, 45_000);
});
