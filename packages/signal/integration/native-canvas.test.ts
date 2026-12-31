import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  DEFAULT_BROADCAST_PROFILE,
  type BroadcastProfile,
} from "../src/index.js";
import {
  decodeCapture,
  expectSteadyRate,
  groupBySize,
} from "./captured-frames.js";
import {
  captureBroadcast,
  CHANNEL,
  expectNoDeliveryPause,
  makeTonedClip,
  program,
  runFfmpeg,
  videoFacts,
} from "./real-ffmpeg.js";

const ITEM_MS = 4_000;
/** How far ahead the next FFmpeg process starts; production uses the same. */
const PREPARE_LEAD_MS = 3_000;
/** Longer than any capture, so nothing is looked up after the last item. */
const LAST_ITEM_MS = 10_000;
/** As long as any item, since a shorter file ends in silence (ADR 0020). */
const MEDIA_SECONDS = LAST_ITEM_MS / 1_000;

/** Encoder effort never shapes a canvas, and Low keeps pace on a busy machine. */
const PROFILE: BroadcastProfile = {
  ...DEFAULT_BROADCAST_PROFILE,
  effort: "low",
};

/** Brighter than anything encoding leaves in black, darker than white text. */
const LIT_LUMA = 100;

/** Between the widths of a stand-in's words and a resume time's: 202 and 345. */
const MIN_MESSAGE_WIDTH = 270;

/**
 * How many of a capture's last frames to leave out. It stops while its last item
 * is still being encoded, and x264 sends a frame before the up to three B-frames
 * shown ahead of it, so those may be missing.
 */
const UNFINISHED_FRAMES = 3;

const NTSC = 30_000 / 1_001;
const FILM = 24_000 / 1_001;

// What a scan records about each fixture. No two share a size or a rate.
const CARTOON = videoFacts(640, 480, { frameRate: { num: 15, den: 1 } });
const SITCOM = videoFacts(1_920, 1_080, {
  frameRate: { num: 30_000, den: 1_001 },
});
const DVD = videoFacts(720, 480, {
  sampleAspectRatio: { num: 32, den: 27 },
  frameRate: { num: 24_000, den: 1_001 },
});

let fixtureDirectory: string;
let cartoonPath: string;
let sitcomPath: string;
let dvdPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-native-canvas-"));
  cartoonPath = join(fixtureDirectory, "cartoon.mkv");
  makeTonedClip(cartoonPath, "testsrc=s=640x480:r=15", {
    seconds: MEDIA_SECONDS,
  });
  sitcomPath = join(fixtureDirectory, "sitcom.mkv");
  makeTonedClip(sitcomPath, "testsrc2=s=1920x1080:r=30000/1001", {
    seconds: MEDIA_SECONDS,
    frequency: 660,
  });
  // A widescreen DVD stores its picture in pixels wider than they are tall.
  dvdPath = join(fixtureDirectory, "dvd.mkv");
  makeTonedClip(
    dvdPath,
    "smptebars=s=720x480:r=24000/1001",
    { seconds: MEDIA_SECONDS, frequency: 880 },
    ...["-vf", "setsar=32/27"],
  );
}, 60_000);

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

describe("real FFmpeg native canvas", () => {
  it("splices items at their own sizes, shapes, and frame rates into one clean signal", async () => {
    const { startsAt, capture, arrivals, commits } = await captureBroadcast(
      (at) => [
        program("cartoon", cartoonPath, at, ITEM_MS, { sourceFacts: CARTOON }),
        program("sitcom", sitcomPath, at + ITEM_MS, ITEM_MS, {
          sourceFacts: SITCOM,
        }),
        program("dvd", dvdPath, at + 2 * ITEM_MS, LAST_ITEM_MS, {
          sourceFacts: DVD,
        }),
      ],
      {
        profile: PROFILE,
        captureMs: 2 * ITEM_MS + 3_500,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );
    expect(commits.map((commit) => commit.cursor)).toEqual([
      { kind: "program", scheduleEntryId: "sitcom", position: 0 },
      { kind: "program", scheduleEntryId: "dvd", position: 0 },
    ]);
    expectNoDeliveryPause(arrivals, startsAt + ITEM_MS);
    expectNoDeliveryPause(arrivals, startsAt + 2 * ITEM_MS);

    const { analysis, frames } = decodeCapture(capture);
    expect(analysis).not.toMatch(/silence_start/);
    const items = groupBySize(frames);
    expect(items.map((item) => item.size)).toEqual([
      "640x480",
      "1920x1080",
      "854x480",
    ]);
    expectSteadyRate(items[0]?.frames ?? [], 15);
    expectSteadyRate(items[1]?.frames ?? [], NTSC);
    expectSteadyRate(items[2]?.frames.slice(0, -UNFINISHED_FRAMES) ?? [], FILM);
  }, 60_000);

  it("keeps a 4:3 program's canvas and rate through its black tail and the off-air interval after it", async () => {
    const MEDIA_MS = 2_000;
    const message = "Programming resumes at 12:00 PM";
    const { startsAt, capture, commits } = await captureBroadcast(
      (at) => [
        program("cartoon", cartoonPath, at, ITEM_MS, {
          sourceFacts: CARTOON,
          durationMs: MEDIA_MS,
        }),
        {
          kind: "off_air",
          channelId: CHANNEL,
          scheduleRevision: 7,
          startsAt: at + ITEM_MS,
          endsAt: at + ITEM_MS + LAST_ITEM_MS,
          message,
        },
      ],
      {
        profile: PROFILE,
        captureMs: ITEM_MS + 3_500,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );
    expect(commits.map((commit) => commit.cursor)).toEqual([
      { kind: "off_air", endsAt: startsAt + ITEM_MS + LAST_ITEM_MS },
    ]);

    const { frames } = decodeCapture(capture);
    expect(groupBySize(frames).map((item) => item.size)).toEqual(["640x480"]);

    // Picture, then a tail of pure black, then black with the card's text.
    const tailAt = frames.findIndex((frame) => frame.brightness <= 16);
    const offAirAt = frames.findIndex(
      (frame, index) => index > tailAt && frame.brightness > 16,
    );
    expect(tailAt).toBe((MEDIA_MS / 1_000) * 15);
    // The boundary cuts the tail short by however long the first process took
    // to start, so only its first half second is certain.
    expect(offAirAt - tailAt).toBeGreaterThan(7);
    expectSteadyRate(frames.slice(0, offAirAt), 15);
    expectSteadyRate(frames.slice(offAirAt), 15);

    // The longest card message has black on both sides, so no letter is lost.
    // `bbox` boxes single bright pixels. `cropdetect` averages whole columns,
    // which a line of text never lifts off black. No text leaves no box, and
    // `NaN` passes no limit.
    const lastSecond = (frames.at(-1)?.atS ?? 0) - 1;
    const report = runFfmpeg(
      [
        ...["-i", "pipe:0", "-an"],
        ...["-vf", `select=gte(t\\,${lastSecond}),bbox=min_val=${LIT_LUMA}`],
        ...["-f", "null", "-"],
      ],
      "FFmpeg could not measure the card's text",
      capture,
    );
    const text = /x1:(\d+) x2:(\d+)/.exec(report);
    const [left, right] = [Number(text?.[1]), Number(text?.[2])];
    expect(left, report).toBeGreaterThan(8);
    expect(right, report).toBeLessThan(640 - 8);
    // Nor is it a shorter message, such as a stand-in's, 202 pixels wide here.
    expect(right - left, report).toBeGreaterThan(MIN_MESSAGE_WIDTH);
  }, 60_000);

  it("airs items of different sizes on one canvas under a fixed profile", async () => {
    const { startsAt, capture, arrivals } = await captureBroadcast(
      (at) => [
        program("cartoon", cartoonPath, at, ITEM_MS, { sourceFacts: CARTOON }),
        program("sitcom", sitcomPath, at + ITEM_MS, LAST_ITEM_MS, {
          sourceFacts: SITCOM,
        }),
      ],
      {
        captureMs: ITEM_MS + 3_500,
        prepareLeadMs: PREPARE_LEAD_MS,
        // Between the two, so one item is scaled up and the other down.
        profile: {
          ...PROFILE,
          sizeMode: "fixed",
          ceiling: 720,
        },
      },
    );
    expectNoDeliveryPause(arrivals, startsAt + ITEM_MS);

    const { analysis, frames } = decodeCapture(capture);
    expect(analysis).not.toMatch(/silence_start/);
    expect(groupBySize(frames).map((item) => item.size)).toEqual(["1280x720"]);
    // The cartoon's side bars make it the darker of the two.
    const boundary = frames.findIndex((frame) => frame.brightness > 110);
    expectSteadyRate(frames.slice(0, boundary), 30);
    expectSteadyRate(frames.slice(boundary, -UNFINISHED_FRAMES), 30);
  }, 60_000);
});
