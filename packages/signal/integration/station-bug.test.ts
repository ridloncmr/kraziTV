// The station bug's proof: BRAND-001's chosen way of drawing it, on the packager's own arguments.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeProcessSpawner, type ProcessSpawner } from "@krazitv/process";
import { afterAll, beforeAll, expect, it } from "vitest";

import { FfmpegSignalPackager } from "../src/ffmpeg/packaging/ffmpeg-signal-packager.js";
import { DEFAULT_BROADCAST_PROFILE, SystemRuntime } from "../src/index.js";
import { offAirSignalItem } from "../src/testing/off-air-signal-item.js";
import { presentMedia } from "../src/testing/packager-harness.js";
import { programSignalItem } from "../src/testing/program-signal-item.js";
import { RecordingLogger } from "../src/testing/recording-logger.js";
import { airItems } from "./aired-items.js";
import { decodeCapture, expectSteadyRate } from "./captured-frames.js";
import {
  DECODE_CLOCK,
  ffmpegPath,
  fontFile,
  hasCatchUpRate,
  makeTonedClip,
  runFfmpeg,
  videoFacts,
} from "./real-ffmpeg.js";

const AIRTIME_MS = 4_000;
/** The second program ends here and its black tail runs to its airtime. */
const MEDIA_MS = 2_000;
const FPS = 30;
/** The bug's height and its distance from both edges, over the canvas height. */
const BUG_HEIGHT = 0.12;
const BUG_MARGIN = 0.04;

let directory: string;
let logoPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  directory = await mkdtemp(join(tmpdir(), "krazitv-station-bug-"));
  logoPath = join(directory, "logo.png");
  runFfmpeg(
    [
      ...["-f", "lavfi", "-i", "color=c=white:s=1024x512,format=rgba"],
      ...["-frames:v", "1", logoPath],
    ],
    "FFmpeg could not draw the logo",
  );
  // Black programs, so everything bright in a frame is the bug or a card's text.
  for (const size of ["640x480", "1920x1080"]) {
    makeTonedClip(clipPath(size), `color=c=black:s=${size}:r=${FPS}`, {
      seconds: 5,
    });
  }
}, 60_000);

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

const clipPath = (size: string): string => join(directory, `${size}.mkv`);

const evenPixels = (pixels: number): number => 2 * Math.round(pixels / 2);

/**
 * Starts every program with the logo in its top right corner. The filter graph
 * opens the logo itself, so it is scaled once and survives a file that changes
 * size partway, and it goes over the finished chain, black tail included. Cards
 * have no fitted picture and pass through untouched. BRAND-007 replaces this
 * with a bug on the item.
 */
const bugDrawingSpawner = (): ProcessSpawner => {
  const spawner = new NodeProcessSpawner();
  return {
    spawn: ({ command, args }) =>
      spawner.spawn({
        command,
        args: args.map((arg, index) => {
          const canvasHeight = Number(/pad=\d+:(\d+)/.exec(arg)?.[1]);
          if (args[index - 1] !== "-vf" || !canvasHeight) return arg;
          const margin = evenPixels(canvasHeight * BUG_MARGIN);
          return [
            `movie=${logoPath},scale=-2:${evenPixels(canvasHeight * BUG_HEIGHT)},format=rgba,colorchannelmixer=aa=0.7[bug]`,
            `[in]${arg}[picture]`,
            `[picture][bug]overlay=x=W-w-${margin}:y=${margin}[out]`,
          ].join(";");
        }),
      }),
  };
};

/** The box around everything bright in each frame, in the order aired. */
const brightBoxes = (
  capture: Buffer,
): { left: number; right: number; top: number; bottom: number }[] => {
  const report = runFfmpeg(
    [
      ...["-i", "pipe:0", "-map", "0:v:0", ...DECODE_CLOCK],
      ...["-vf", "cropdetect=limit=20:round=2:skip=0:reset=1"],
      ...["-f", "null", "-"],
    ],
    "FFmpeg could not find the bug",
    capture,
  );
  return [...report.matchAll(/x1:(\d+) x2:(\d+) y1:(\d+) y2:(\d+)/g)].map(
    ([, x1, x2, y1, y2]) => ({
      left: Number(x1),
      right: Number(x2) + 1,
      top: Number(y1),
      bottom: Number(y2) + 1,
    }),
  );
};

it("keeps the bug the same relative size at 480p and 1080p, through a black tail, and across splices to a card and back", async () => {
  const runtime = new SystemRuntime();
  const logger = new RecordingLogger();
  const packager = new FfmpegSignalPackager({
    ffmpegPath,
    hasCatchUpRate,
    logger,
    spawner: bugDrawingSpawner(),
    isMediaPresent: presentMedia,
    timers: runtime,
    clock: runtime,
    offAirFontFile: fontFile,
  });

  const capture = await airItems(
    packager,
    [
      {
        item: programSignalItem({
          mediaPath: clipPath("640x480"),
          sourceFacts: videoFacts(640, 480),
          playDurationMs: AIRTIME_MS,
        }),
        airtimeMs: AIRTIME_MS,
      },
      {
        item: offAirSignalItem({ airtimeMs: AIRTIME_MS }),
        airtimeMs: AIRTIME_MS,
      },
      {
        item: programSignalItem({
          scheduleEntryId: "entry-2",
          mediaPath: clipPath("1920x1080"),
          sourceFacts: videoFacts(1_920, 1_080),
          playDurationMs: MEDIA_MS,
          blackTailMs: AIRTIME_MS - MEDIA_MS,
        }),
        airtimeMs: AIRTIME_MS,
      },
    ],
    { ...DEFAULT_BROADCAST_PROFILE, effort: "low" },
  );

  expect(logger.warns).toEqual([]);
  // Fails on a corrupt frame or a timestamp that runs backward at a splice.
  const { frames } = decodeCapture(capture);
  const boxes = brightBoxes(capture);
  expect(boxes).toHaveLength(frames.length);

  const secondAt = frames.findIndex(({ size }) => size === "1920x1080");
  // The card's centered text starts lower than the bug ever does.
  const cardAt = boxes.findIndex(({ top }) => top > 100);
  const items = [
    { height: 480, width: 640, from: 0, to: cardAt },
    { height: 1_080, width: 1_920, from: secondAt, to: frames.length },
  ];
  expect(boxes.slice(cardAt, secondAt).every(({ top }) => top > 100)).toBe(
    true,
  );
  for (const { height, width, from, to } of items) {
    expectSteadyRate(frames.slice(from, to), FPS);
    for (const { left, right, top, bottom } of boxes.slice(from, to)) {
      // Two pixels of rounding and compression at the smaller size.
      const tolerance = 2 / 480;
      expect(Math.abs((bottom - top) / height - BUG_HEIGHT)).toBeLessThan(
        tolerance,
      );
      expect(Math.abs((right - left) / height - 2 * BUG_HEIGHT)).toBeLessThan(
        2 * tolerance,
      );
      expect(Math.abs(top / height - BUG_MARGIN)).toBeLessThan(tolerance);
      expect(Math.abs((width - right) / height - BUG_MARGIN)).toBeLessThan(
        tolerance,
      );
    }
  }
  // The second program's own media is two seconds; the rest is its tail.
  expect(frames.length - secondAt).toBeGreaterThan(
    (MEDIA_MS / 1_000) * FPS + FPS,
  );
  // No splice leaves the viewer without a new picture for half a second.
  const steps = frames
    .slice(1)
    .map(({ atS }, index) => atS - (frames[index]?.atS ?? 0));
  expect(Math.max(...steps)).toBeLessThan(0.5);
}, 60_000);
