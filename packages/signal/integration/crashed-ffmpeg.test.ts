import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MPEG_TS_PACKET_BYTES } from "../src/ffmpeg/mpeg-ts/mpeg-ts-packet-run.js";
import { MpegTsTimestamps } from "../src/ffmpeg/mpeg-ts/mpeg-ts-timestamps.js";
import { decodeCapture, groupBySize } from "./captured-frames.js";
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

let fixtureDirectory: string;
let showPath: string;
let nextPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-crashed-ffmpeg-"));
  showPath = join(fixtureDirectory, "show.mkv");
  makeTonedClip(
    showPath,
    "color=c=black:s=640x360:r=30",
    { seconds: SHOW_MS / 1_000 },
    ...["-vf", `geq=lum='16+${LUMA_PER_SECOND}*T':cb=128:cr=128`],
  );
  nextPath = join(fixtureDirectory, "next.mkv");
  makeTonedClip(nextPath, "testsrc=s=320x240:r=30", { seconds: 10 });
}, 120_000);

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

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
  it("brings the show back from where the viewer was, with nothing of it lost, repeated, or late", async () => {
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
    console.info("[crash]", { before, least, after, cardMs, airedMs });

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
});
