// Airs black programs with a station bug, on whichever encoder a suite names, and checks where it is.
import { join } from "node:path";

import { expect } from "vitest";

import {
  createFfmpegSignalPackager,
  DEFAULT_BROADCAST_PROFILE,
  SystemRuntime,
} from "../src/index.js";
import type { StationBug } from "../src/krazi-morph/contracts.js";
import { offAirSignalItem } from "../src/testing/off-air-signal-item.js";
import { programSignalItem } from "../src/testing/program-signal-item.js";
import { RecordingLogger } from "../src/testing/recording-logger.js";
import type { CurrentEncoder } from "../src/video-encoder/contracts.js";
import { airItems } from "./aired-items.js";
import { decodeCapture, expectSteadyRate } from "./captured-frames.js";
import { makeChangingRecording } from "./changing-recording.js";
import {
  DECODE_CLOCK,
  ffmpegPath,
  fontFile,
  hasCatchUpRate,
  makeTonedClip,
  runFfmpeg,
  videoFacts,
  wait,
} from "./real-ffmpeg.js";

const AIRTIME_MS = 4_000;
/** The second program's own media ends here, and its black tail runs on. */
const MEDIA_MS = 2_000;
const FPS = 30;
/** A Large bug's height and its distance from both edges, over the canvas height. */
const BUG_HEIGHT = 0.12;
const BUG_MARGIN = 0.04;

/** The box around what is bright in one frame; the far edges are just past it. */
interface BrightBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Draws a plain logo, twice as wide as it is tall unless a suite says otherwise. */
export function makeLogo(
  path: string,
  { color, size = "1024x512" }: { color: string; size?: string },
): void {
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i", `color=c=${color}:s=${size},format=rgba`],
      ...["-frames:v", "1", "-update", "1", path],
    ],
    "FFmpeg could not draw the logo",
  );
}

/**
 * Draws a white disc with black hidden under its clear background, as resvg
 * leaves an uploaded SVG and many programs save a PNG.
 */
function makeRoundLogo(path: string): void {
  const inside = "lte(hypot(X-512\\,Y-512)\\,500)";
  const value = `255*${inside}`;
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i"],
      `color=c=white:s=1024x1024,format=rgba,geq=r=${value}:g=${value}:b=${value}:a=${value}`,
      ...["-frames:v", "1", "-update", "1", path],
    ],
    "FFmpeg could not draw the round logo",
  );
}

/** A Large bug in the top right corner. */
export const largeBug = (
  logoPath: string,
  overrides: Partial<StationBug> = {},
): StationBug => ({
  logoPath,
  corner: "top_right",
  size: "large",
  opacity: 0.7,
  ...overrides,
});

/** The box around everything bright in each frame, in the order aired. */
export function brightBoxes(
  video: Buffer,
  detector = "cropdetect=limit=20:round=2:skip=0:reset=1",
): BrightBox[] {
  const report = runFfmpeg(
    [
      ...["-i", "pipe:0", "-map", "0:v:0", ...DECODE_CLOCK],
      ...["-vf", detector, "-f", "null", "-"],
    ],
    "FFmpeg could not find the bug",
    video,
  );
  return [...report.matchAll(/x1:(\d+) x2:(\d+) y1:(\d+) y2:(\d+)/g)].map(
    ([, x1, x2, y1, y2]) => ({
      left: Number(x1),
      right: Number(x2) + 1,
      top: Number(y1),
      bottom: Number(y2) + 1,
    }),
  );
}

/**
 * Asserts that the only bright thing in every frame is the logo, at its share of
 * the canvas and in its corner, so the other corners are empty.
 */
function expectOnlyTheBug(
  boxes: readonly BrightBox[],
  { width, height }: { width: number; height: number },
): void {
  // Two pixels of rounding and compression at the smallest size.
  const tolerance = 2 / 480;
  for (const { left, right, top, bottom } of boxes) {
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

/** A packager on one encoder, or in software, and what it logs. */
const packagerOn = (encoder?: CurrentEncoder) => {
  const runtime = new SystemRuntime();
  const logger = new RecordingLogger();
  return {
    logger,
    packager: createFfmpegSignalPackager({
      ffmpegPath,
      hasCatchUpRate,
      logger,
      timers: runtime,
      clock: runtime,
      offAirFontFile: fontFile,
      ...(encoder && { currentEncoder: () => encoder }),
    }),
  };
};

/**
 * Airs a 480p program with a bug, a card, and a 1080p program with a bug and a
 * black tail, and asserts that the bug keeps its relative size, stays through the
 * tail, is not on the card, and that no splice breaks the timestamps.
 */
export async function expectBugAcrossSplices(
  directory: string,
  encoder?: CurrentEncoder,
): Promise<void> {
  const logoPath = join(directory, "logo.png");
  makeLogo(logoPath, { color: "white" });
  // Black programs, so everything bright in a frame is the bug or a card's text.
  const clipPath = (size: string): string => join(directory, `${size}.mkv`);
  for (const size of ["640x480", "1920x1080"]) {
    makeTonedClip(clipPath(size), `color=c=black:s=${size}:r=${FPS}`, {
      seconds: 5,
    });
  }
  const { logger, packager } = packagerOn(encoder);
  const capture = await airItems(
    packager,
    [
      {
        item: programSignalItem({
          mediaPath: clipPath("640x480"),
          sourceFacts: videoFacts(640, 480),
          stationBug: largeBug(logoPath),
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
          stationBug: largeBug(logoPath),
          playDurationMs: MEDIA_MS,
          blackTailMs: AIRTIME_MS - MEDIA_MS,
        }),
        airtimeMs: AIRTIME_MS,
      },
    ],
    { ...DEFAULT_BROADCAST_PROFILE, effort: "low" },
  );

  // No retry and no stand-in.
  expect(logger.warns).toEqual([]);
  // Fails on a corrupt frame or a timestamp that runs backward at a splice.
  const { frames } = decodeCapture(capture);
  const boxes = brightBoxes(capture);
  expect(boxes).toHaveLength(frames.length);

  const secondAt = frames.findIndex(({ size }) => size === "1920x1080");
  // The card's centered text starts lower than the bug ever does.
  const cardAt = boxes.findIndex(({ top }) => top > 100);
  expect(boxes.slice(cardAt, secondAt).every(({ top }) => top > 100)).toBe(
    true,
  );
  expectSteadyRate(frames.slice(0, cardAt), FPS);
  expectOnlyTheBug(boxes.slice(0, cardAt), { width: 640, height: 480 });
  expectSteadyRate(frames.slice(secondAt), FPS);
  expectOnlyTheBug(boxes.slice(secondAt), { width: 1_920, height: 1_080 });
  // The second program's own media is two seconds; the rest is its tail.
  expect(frames.length - secondAt).toBeGreaterThan(
    (MEDIA_MS / 1_000) * FPS + FPS,
  );
  // No splice leaves the viewer without a new picture for half a second.
  const steps = frames
    .slice(1)
    .map(({ atS }, index) => atS - (frames[index]?.atS ?? 0));
  expect(Math.max(...steps)).toBeLessThan(0.5);
}

/** Asserts that the bug stays, in place, when a file changes size and then pixel format partway. */
export async function expectBugThroughSizeChange(
  directory: string,
  encoder?: CurrentEncoder,
): Promise<void> {
  const logoPath = join(directory, "logo.png");
  makeLogo(logoPath, { color: "white" });
  const recording = await makeChangingRecording(
    directory,
    (size) => `color=c=black:s=${size}:r=${FPS}`,
  );
  const { logger, packager } = packagerOn(encoder);
  const capture = await airItems(packager, [
    {
      item: programSignalItem({
        mediaPath: recording,
        sourceFacts: videoFacts(1_280, 720),
        stationBug: largeBug(logoPath),
        playDurationMs: 6_000,
      }),
      airtimeMs: 7_500,
    },
  ]);

  expect(logger.warns).toEqual([]);
  const { frames } = decodeCapture(capture);
  const boxes = brightBoxes(capture);
  expect(boxes).toHaveLength(frames.length);
  // Every frame of all three parts, the last frame held after them included.
  expect(frames.length).toBeGreaterThan(6 * FPS - 10);
  expectOnlyTheBug(boxes, { width: 1_280, height: 720 });
}

/**
 * Asserts that a round white logo leaves no trace on a white show: a scaler that
 * mixes in what its clear background hides draws a dark ring around it.
 */
export async function expectNoOutline(
  directory: string,
  encoder?: CurrentEncoder,
): Promise<void> {
  const logoPath = join(directory, "round.png");
  makeRoundLogo(logoPath);
  const mediaPath = join(directory, "white.mkv");
  makeTonedClip(mediaPath, `color=c=white:s=1920x1080:r=${FPS}`, {
    seconds: 5,
  });
  const { logger, packager } = packagerOn(encoder);
  const capture = await airItems(packager, [
    {
      item: programSignalItem({
        mediaPath,
        sourceFacts: videoFacts(1_920, 1_080),
        stationBug: largeBug(logoPath, { opacity: 1 }),
        playDurationMs: AIRTIME_MS,
      }),
      airtimeMs: AIRTIME_MS,
    },
  ]);

  expect(logger.warns).toEqual([]);
  const report = runFfmpeg(
    [
      ...["-i", "pipe:0", "-an", "-vf"],
      "signalstats,metadata=print:key=lavfi.signalstats.YMIN",
      ...["-f", "null", "-"],
    ],
    "FFmpeg could not measure the show's brightness",
    capture,
  );
  const darkest = [...report.matchAll(/YMIN=(\d+)/g)].map(([, luma]) =>
    Number(luma),
  );
  expect(darkest.length).toBeGreaterThan(2 * FPS);
  // White is 235. The ring was 179, and compression alone moves it a little.
  expect(Math.min(...darkest)).toBeGreaterThan(228);
}

/**
 * Airs a recording that changes size and pixel format partway, which makes FFmpeg
 * open the logo again, and does something to the logo's file first. Answers what
 * was logged and the bug's place in each frame.
 */
export async function airWhileLogoChanges(
  directory: string,
  change: (logoPath: string) => Promise<void>,
  // Four seconds before the first change, of which FFmpeg reads 1.5 at once.
  { partSeconds = 4, airtimeMs = 9_000 } = {},
): Promise<{ warnings: string[]; boxes: BrightBox[] }> {
  const logoPath = join(directory, "changing.png");
  makeLogo(logoPath, { color: "white" });
  const mediaPath = await makeChangingRecording(
    directory,
    (size) => `color=c=black:s=${size}:r=${FPS}`,
    partSeconds,
  );
  const { logger, packager } = packagerOn();
  const airing = airItems(packager, [
    {
      item: programSignalItem({
        mediaPath,
        sourceFacts: videoFacts(1_280, 720),
        stationBug: largeBug(logoPath),
        playDurationMs: airtimeMs,
      }),
      airtimeMs,
    },
  ]);
  // Well after FFmpeg opens the logo, and well before it reads as far as the change.
  await wait(1_200);
  await change(logoPath);
  const capture = await airing;
  decodeCapture(capture);
  return {
    warnings: logger.warns.map(({ message }) => message),
    boxes: brightBoxes(capture),
  };
}
