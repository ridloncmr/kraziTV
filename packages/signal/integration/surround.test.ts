import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_BROADCAST_PROFILE } from "../src/index.js";
import { decodeCapture, groupBySize } from "./captured-frames.js";
import { decodedLayouts, soundSpans } from "./captured-sound.js";
import {
  captureBroadcast,
  CHANNEL,
  expectNoDeliveryPause,
  makeTonedClip,
  program,
  runFfmpeg,
  TONE_IN_EVERY_SPEAKER,
  videoFacts,
} from "./real-ffmpeg.js";

const ITEM_MS = 4_000;
const PREPARE_LEAD_MS = 3_000;
/** Longer than the capture, so nothing is looked up after the last item. */
const LAST_ITEM_MS = 10_000;

let directory: string;
let stereoPath: string;
let surroundPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  directory = await mkdtemp(join(tmpdir(), "krazitv-surround-"));
  stereoPath = join(directory, "stereo.mkv");
  makeTonedClip(
    stereoPath,
    "testsrc=s=320x240:r=30",
    { seconds: 6 },
    ...["-ac", "2"],
  );
  // The tone in every speaker, so the back ones are heard only in this item.
  surroundPath = join(directory, "surround.mkv");
  makeTonedClip(
    surroundPath,
    "testsrc=s=640x480:r=30",
    { seconds: 3 },
    ...TONE_IN_EVERY_SPEAKER,
  );
}, 60_000);

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("real FFmpeg surround", () => {
  it("keeps six channels through a stereo item, a 5.1 item and its black tail, off-air time, and a stand-in", async () => {
    const { startsAt, capture, arrivals, commits } = await captureBroadcast(
      (at) => [
        program("stereo", stereoPath, at, ITEM_MS, {
          sourceFacts: videoFacts(320, 240),
        }),
        program("surround", surroundPath, at + ITEM_MS, ITEM_MS, {
          sourceFacts: videoFacts(640, 480),
          durationMs: 2_500,
        }),
        {
          kind: "off_air",
          channelId: CHANNEL,
          scheduleRevision: 7,
          startsAt: at + 2 * ITEM_MS,
          endsAt: at + 3 * ITEM_MS,
          message: "Programming resumes at 8:00 PM",
        },
        program(
          "missing",
          join(directory, "missing.mkv"),
          at + 3 * ITEM_MS,
          LAST_ITEM_MS,
          { sourceFacts: videoFacts(320, 240) },
        ),
      ],
      {
        captureMs: 3 * ITEM_MS + 3_000,
        prepareLeadMs: PREPARE_LEAD_MS,
        profile: { ...DEFAULT_BROADCAST_PROFILE, sound: "surround" },
      },
    );
    expect(commits.map((commit) => commit.cursor)).toEqual([
      { kind: "program", scheduleEntryId: "surround", position: 0 },
      { kind: "off_air", endsAt: startsAt + 3 * ITEM_MS },
      { kind: "program", scheduleEntryId: "missing", position: 0 },
    ]);
    for (const boundary of [1, 2, 3]) {
      expectNoDeliveryPause(arrivals, startsAt + boundary * ITEM_MS);
    }

    // The sizes show that each item aired: off-air time keeps the 5.1 item's.
    const { frames } = decodeCapture(capture);
    expect(groupBySize(frames).map((item) => item.size)).toEqual([
      "320x240",
      "640x480",
      "320x240",
    ]);

    const layouts = decodedLayouts(capture);
    // At 48 kHz an AAC frame lasts 1024 samples, so this is most of the capture.
    expect(layouts.length).toBeGreaterThan(12 * (48_000 / 1_024));
    expect(new Set(layouts)).toEqual(new Set(["6 5.1"]));

    // The front speakers carry both items; the back ones only the 5.1 item.
    const [front, ...laterFront] = soundSpans(capture, "FL");
    const [back, ...laterBack] = soundSpans(capture, "BL");
    expect([laterFront, laterBack]).toEqual([[], []]);
    expect(front?.from).toBeLessThan(0.1);
    expect(back?.from).toBeGreaterThan(2.5);
    expect(back?.to).toBeCloseTo(front?.to ?? 0, 1);
    expect((back?.to ?? 0) - (back?.from ?? 0)).toBeGreaterThan(2);
  }, 60_000);
});
