import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFfmpegSignalPackager, SystemRuntime } from "../src/index.js";
import { programSignalItem } from "../src/testing/program-signal-item.js";
import { airItems } from "./aired-items.js";
import {
  decodeCapture,
  expectSteadyRate,
  groupBySize,
} from "./captured-frames.js";
import {
  captureBroadcast,
  expectReadyAt,
  ffmpegPath,
  fontFile,
  hasCatchUpRate,
  longestGapMs,
  makeTonedClip,
  program,
  runFfmpeg,
  silentLogger,
  STALL_RECOVERY_CEILING_MS,
  videoFacts,
  wait,
} from "./real-ffmpeg.js";

const ITEM_MS = 4_000;
const PREPARE_LEAD_MS = 3_000;
/** The shortest clip a break airs, and so the least time a card has to start. */
const CLIP_MS = PREPARE_LEAD_MS;
const CLIP_COUNT = 6;

let fixtureDirectory: string;
let tonedPath: string;
let missingPath: string;
let unreadablePath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-failed-item-"));
  // A toned program, so the stand-in's silence is the only silence.
  tonedPath = join(fixtureDirectory, "toned.mkv");
  makeTonedClip(tonedPath, "testsrc=s=320x240:r=30", { seconds: 10 });
  // Deleted, or on a mount that went away, since the catalog scan.
  missingPath = join(fixtureDirectory, "missing.mkv");
  // There, so the media check passes, but nothing FFmpeg can read.
  unreadablePath = join(fixtureDirectory, "unreadable.mkv");
  await writeFile(unreadablePath, randomBytes(200_000));
});

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

/**
 * Makes a file whose open does not answer until something writes to it, as on
 * a sleeping disk or a mount that went away: a named pipe.
 */
function makeUnopenedFile(name: string): string {
  const path = join(fixtureDirectory, name);
  execFileSync("mkfifo", [path]);
  return path;
}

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
      { kind: "program", scheduleEntryId: "missing" },
      { kind: "program", scheduleEntryId: "third" },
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

  it("has a card ready at each boundary through a break of unreadable clips", async () => {
    const breakAt = 2 * ITEM_MS;
    const { startsAt, capture, arrivals, commits } = await captureBroadcast(
      (at) => [
        program("first", tonedPath, at, breakAt),
        ...Array.from({ length: CLIP_COUNT }, (_, index) =>
          program(
            `clip-${index}`,
            unreadablePath,
            at + breakAt + index * CLIP_MS,
            CLIP_MS,
          ),
        ),
        program("last", tonedPath, at + breakAt + CLIP_COUNT * CLIP_MS, 10_000),
      ],
      {
        captureMs: breakAt + CLIP_COUNT * CLIP_MS + 4_000,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );

    // A card that starts at its commit costs the viewer its start each time,
    // which is never given back (ADR 0020).
    expect(commits).toHaveLength(CLIP_COUNT + 1);
    for (let index = 0; index <= CLIP_COUNT; index += 1) {
      // Only its start: a 3 s card has sent all of itself soon after it.
      expectReadyAt(arrivals, startsAt + breakAt + index * CLIP_MS);
    }
    // One silence from the first clip to the next program, whole to a second.
    const { analysis } = decodeCapture(capture);
    const silences = [...analysis.matchAll(/silence_duration: ([\d.]+)/g)];
    expect(silences).toHaveLength(1);
    expect(Number(silences[0]?.[1])).toBeGreaterThan(
      (CLIP_COUNT * CLIP_MS) / 1_000 - 1,
    );
  }, 60_000);

  it("outlasts a boundary that comes 5 s late after a card held for an unreadable file", async () => {
    const runtime = new SystemRuntime();
    const packager = createFfmpegSignalPackager({
      logger: silentLogger,
      timers: runtime,
      clock: runtime,
      ffmpegPath,
      hasCatchUpRate,
      offAirFontFile: fontFile,
    });
    const airing = (mediaPath: string, playDurationMs: number) => ({
      item: programSignalItem({ mediaPath, mediaOffsetMs: 0, playDurationMs }),
      airtimeMs: playDurationMs,
    });

    // The card starts before its item does, so it finishes that much early and
    // is silent past the stall limit when the boundary waits for a scan.
    const capture = await airItems(packager, [
      airing(tonedPath, ITEM_MS),
      airing(unreadablePath, 6_000),
      { ...airing(tonedPath, 9_000), lateMs: 5_000 },
    ]);

    // A session that ended would have refused the late commit. Tone, one
    // silence, then tone again from the program that came late.
    const { analysis } = decodeCapture(capture);
    expect(analysis.match(/silence_start/g)).toHaveLength(1);
    expect(analysis.match(/silence_end/g)).toHaveLength(1);
  }, 60_000);

  it("airs a stand-in over a file that never opens, then the next program", async () => {
    const unopened = makeUnopenedFile("never-opens.mkv");
    const boundaryAt = 2 * ITEM_MS;
    const { startsAt, capture, arrivals, commits } = await captureBroadcast(
      (at) => [
        program("first", tonedPath, at, boundaryAt),
        program("unopened", unopened, at + boundaryAt, 10_000),
        program("last", tonedPath, at + boundaryAt + 10_000, 10_000),
      ],
      {
        captureMs: boundaryAt + 10_000 + 3_000,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );

    expect(commits).toHaveLength(2);
    // Counted from the program's last output, not from the boundary.
    expect(
      longestGapMs(
        arrivals,
        startsAt + boundaryAt - 4_000,
        startsAt + boundaryAt + 8_000,
      ),
    ).toBeLessThan(STALL_RECOVERY_CEILING_MS);
    const { analysis } = decodeCapture(capture);
    expect(analysis.match(/silence_start/g)).toHaveLength(1);
    expect(analysis.match(/silence_end/g)).toHaveLength(1);
  }, 60_000);

  it("airs a card for each clip of a break whose files never open", async () => {
    const unopened = makeUnopenedFile("clips-never-open.mkv");
    const breakAt = 2 * ITEM_MS;
    const { startsAt, arrivals, commits } = await captureBroadcast(
      (at) => [
        program("first", tonedPath, at, breakAt),
        ...[0, 1, 2].map((index) =>
          program(
            `clip-${index}`,
            unopened,
            at + breakAt + index * CLIP_MS,
            CLIP_MS,
          ),
        ),
        program("last", tonedPath, at + breakAt + 3 * CLIP_MS, 10_000),
      ],
      {
        captureMs: breakAt + 3 * CLIP_MS + 3_000,
        prepareLeadMs: PREPARE_LEAD_MS,
      },
    );

    // The first clip may end as its card starts; each later card starts with
    // its clip, so it airs for most of it.
    expect(commits).toHaveLength(4);
    for (const index of [1, 2]) {
      const clipAt = startsAt + breakAt + index * CLIP_MS;
      expect(longestGapMs(arrivals, clipAt, clipAt + CLIP_MS)).toBeLessThan(
        CLIP_MS - 500,
      );
    }
  }, 60_000);

  it("cuts from the stand-in to a file that opens late, from its beginning", async () => {
    const unopened = makeUnopenedFile("opens-late.mkv");
    const boundaryAt = 2 * ITEM_MS;
    const broadcast = captureBroadcast(
      (at) => [
        program("first", tonedPath, at, boundaryAt),
        program("late", unopened, at + boundaryAt, 16_000),
      ],
      { captureMs: boundaryAt + 12_000, prepareLeadMs: PREPARE_LEAD_MS },
    );
    await wait(boundaryAt + 7_000);
    const openedAt = Date.now();
    const writer = spawn("sh", [
      "-c",
      'cat "$1" > "$2"',
      "sh",
      tonedPath,
      unopened,
    ]);
    const { capture, arrivals } = await broadcast;
    writer.kill();

    expect(longestGapMs(arrivals, openedAt, openedAt + 4_000)).toBeLessThan(
      2_500,
    );
    // Tone, the card's silence, then tone again from the file that opened.
    const { analysis } = decodeCapture(capture);
    expect(analysis.match(/silence_start/g)).toHaveLength(1);
    expect(analysis.match(/silence_end/g)).toHaveLength(1);
  }, 60_000);
});
