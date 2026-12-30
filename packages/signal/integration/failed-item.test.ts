import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  decodeCapture,
  expectSteadyRate,
  groupBySize,
} from "./captured-frames.js";
import {
  captureBroadcast,
  makeTonedClip,
  program,
  runFfmpeg,
  videoFacts,
} from "./real-ffmpeg.js";

const ITEM_MS = 4_000;
const PREPARE_LEAD_MS = 3_000;

let fixtureDirectory: string;
let tonedPath: string;
let missingPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-failed-item-"));
  // A toned program, so the stand-in's silence is the only silence.
  tonedPath = join(fixtureDirectory, "toned.mkv");
  makeTonedClip(tonedPath, "testsrc=s=320x240:r=30", { seconds: 10 });
  // Deleted, or on a mount that went away, since the catalog scan.
  missingPath = join(fixtureDirectory, "missing.mkv");
});

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

describe("real FFmpeg failed item", () => {
  it("airs a stand-in at a missing 480p file's own size and rate, then the next program", async () => {
    const { capture, commits } = await captureBroadcast(
      (at) => [
        program("first", tonedPath, at, ITEM_MS),
        program("missing", missingPath, at + ITEM_MS, ITEM_MS, {
          sourceFacts: videoFacts(640, 480, { frameRate: { num: 15, den: 1 } }),
        }),
        // Long enough that its own following lookup falls after the capture.
        program("third", tonedPath, at + 2 * ITEM_MS, 10_000),
      ],
      {
        captureMs: 2 * ITEM_MS + 3_000,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );
    expect(commits.map((commit) => commit.cursor)).toEqual([
      { kind: "program", scheduleEntryId: "missing", position: 0 },
      { kind: "program", scheduleEntryId: "third", position: 0 },
    ]);

    // Tone, then the stand-in's silence across the missing program, then
    // tone again from the next program, all in one decodable stream.
    const { analysis, frames } = decodeCapture(capture);
    expect(analysis.match(/silence_start/g)).toHaveLength(1);
    expect(analysis).toMatch(/silence_end/);
    // The programs' facts are unknown, so only the stand-in is 480p.
    const items = groupBySize(frames);
    expect(items.map((item) => item.size)).toEqual([
      "1920x1080",
      "640x480",
      "1920x1080",
    ]);
    expectSteadyRate(items[1]?.frames ?? [], 15);
  }, 45_000);

  it("lets a viewer tune in to a stand-in when the airing program's file is missing", async () => {
    const { capture } = await captureBroadcast(
      (at) => [program("missing", missingPath, at, 60_000)],
      { captureMs: 4_000, prepareLeadMs: PREPARE_LEAD_MS },
    );

    const { analysis, frames } = decodeCapture(
      capture,
      "signalstats,metadata=print",
    );
    expect(groupBySize(frames).map((item) => item.size)).toEqual(["1920x1080"]);
    expect(analysis).toMatch(/silence_start/);
    // Mostly black, with the card's white text on every frame.
    const brightest = [...analysis.matchAll(/signalstats\.YMAX=(\d+)/g)];
    expect(brightest.length).toBeGreaterThan(30);
    expect(Math.max(...frames.map((frame) => frame.brightness))).toBeLessThan(
      40,
    );
    expect(
      Math.min(...brightest.map((match) => Number(match[1]))),
    ).toBeGreaterThan(200);
  }, 45_000);
});
