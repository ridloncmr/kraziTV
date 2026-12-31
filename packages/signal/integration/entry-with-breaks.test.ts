import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { decodeCapture, groupBySize } from "./captured-frames.js";
import {
  captureBroadcast,
  makeTonedClip,
  program,
  runFfmpeg,
  videoFacts,
} from "./real-ffmpeg.js";

const PREPARE_LEAD_MS = 3_000;
/** The shortest clip a break airs. */
const CLIP_MS = PREPARE_LEAD_MS;
/** Where the show's break falls in its file: white before it, black after. */
const BREAK_AT_MS = 20_000;
const SHOW_MS = 60_000;
/** Mean luma no black frame reaches and no white one falls to. */
const MID_GRAY = 125;

let fixtureDirectory: string;
let showPath: string;
let clipPath: string;
let cutOffPath: string;
let unreadablePath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-entry-breaks-"));
  showPath = join(fixtureDirectory, "show.mkv");
  makeTonedClip(
    showPath,
    "color=c=white:s=640x480:r=30",
    { seconds: SHOW_MS / 1_000 },
    ...["-vf", `drawbox=c=black:t=fill:enable='gte(t,${BREAK_AT_MS / 1_000})'`],
  );
  clipPath = join(fixtureDirectory, "clip.mkv");
  makeTonedClip(clipPath, "testsrc=s=640x360:r=30", {
    seconds: CLIP_MS / 1_000,
  });
  // Half copied, so it opens and then ends early.
  cutOffPath = join(fixtureDirectory, "cut-off.mkv");
  const clip = await readFile(clipPath);
  await writeFile(cutOffPath, clip.subarray(0, clip.length / 2));
  // There, so the media check passes, but nothing FFmpeg can read.
  unreadablePath = join(fixtureDirectory, "unreadable.mkv");
  await writeFile(unreadablePath, randomBytes(200_000));
}, 120_000);

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

/** One segment of the show, from `startOffsetMs` in its file. */
function segment(
  position: number,
  startsAt: number,
  startOffsetMs: number,
  airtimeMs: number,
) {
  return program("show", showPath, startsAt, airtimeMs, {
    position,
    durationMs: SHOW_MS,
    startOffsetMs,
    sourceFacts: videoFacts(640, 480),
  });
}

describe("real FFmpeg entry with breaks", () => {
  it("never shows a viewer who tunes in just after a break the scene before it", async () => {
    const { capture } = await captureBroadcast(
      (at) => [segment(4, at, BREAK_AT_MS, SHOW_MS - BREAK_AT_MS)],
      {
        tuneOffsetMs: 2_000,
        captureMs: 6_000,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );

    const { frames } = decodeCapture(capture);
    // The two seconds aired since the break, and what aired live after them.
    expect(frames.length).toBeGreaterThan(4 * 30);
    expect(frames.filter((frame) => frame.brightness > MID_GRAY)).toEqual([]);
  }, 45_000);

  it("airs a break with a clip that ends early and one FFmpeg cannot read, then the show from where it stopped", async () => {
    // Joined far enough into the show that its first segment has its backlog.
    const tuneOffsetMs = 12_000;
    const clips = [clipPath, cutOffPath, unreadablePath, clipPath];
    const resumesAt = BREAK_AT_MS + clips.length * CLIP_MS;
    const { capture, commits } = await captureBroadcast(
      (at) => [
        segment(0, at, 0, BREAK_AT_MS),
        ...clips.map((path, index) =>
          program("show", path, at + BREAK_AT_MS + index * CLIP_MS, CLIP_MS, {
            position: index + 1,
            mediaItemId: `clip-${index}`,
            sourceFacts: videoFacts(640, 360),
          }),
        ),
        segment(clips.length + 1, at + resumesAt, BREAK_AT_MS, 30_000),
      ],
      {
        tuneOffsetMs,
        captureMs: resumesAt + 4_000,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );

    expect(commits.map(({ cursor }) => cursor)).toEqual(
      [1, 2, 3, 4, 5].map((position) => ({
        kind: "program",
        scheduleEntryId: "show",
        position,
      })),
    );
    const groups = groupBySize(decodeCapture(capture).frames);
    expect(groups.map(({ size }) => size)).toEqual([
      "640x480",
      "640x360",
      "640x480",
    ]);
    const [before, clipped, after] = groups.map(({ frames }) => frames);
    // White to the last frame before the break and black from the first after
    // it: nothing of the show airs twice, and nothing of it airs early.
    expect(
      before?.filter((frame) => frame.brightness < MID_GRAY).length,
    ).toBeLessThanOrEqual(1);
    expect(
      after?.filter((frame) => frame.brightness > MID_GRAY).length,
    ).toBeLessThanOrEqual(1);
    // The break lasts as long as its clips were to, whatever became of them.
    const breakS = (after?.[0]?.atS ?? 0) - (clipped?.[0]?.atS ?? 0);
    expect(Math.abs(breakS - (clips.length * CLIP_MS) / 1_000)).toBeLessThan(
      0.5,
    );
  }, 90_000);
});
