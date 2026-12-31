// What becomes of a TV recording whose keyframes are far apart, for the suites that air one on each encoder.
import { copyFile } from "node:fs/promises";
import { join } from "node:path";

import { expect } from "vitest";

import type { CurrentEncoder } from "../src/video-encoder/contracts.js";
import { decodeCapture, type DecodedFrame } from "./captured-frames.js";
import {
  captureBroadcast,
  makeTonedClip,
  program,
  runFfmpeg,
  signalFfmpegFor,
  videoFacts,
  wait,
} from "./real-ffmpeg.js";

const FPS = 30;
const RECORDING_MS = 60_000;
/** The picture brightens by this much a second, so a frame tells its time. */
const LUMA_PER_SECOND = 3.5;
/** How far a frame's time may be from its place: a crash's hole, and rounding. */
const OFF_PLACE_S = 0.7;
/** Tuned this far in, a viewer has the ten seconds before it as well. */
const TUNE_AT_MS = 20_000;
const BACKLOG_MS = 10_000;
/** A second past the keyframe at 24 s, so the next is far away. */
const FAULT_AT_MS = 25_000;
const CLIP_MS = 3_000;
/** The offline card, which is darker than the recording ever is here. */
const DARKEST_RECORDING = 40;
/** The most a card may show while a crashed program starts again. */
const MOST_CARD_FRAMES = 3 * FPS;
const FACTS = { sourceFacts: videoFacts(640, 360), durationMs: RECORDING_MS };

type Codec = "h264" | "hevc";

/** What airs: a crash on the air, a tune partway in, or a return from a break. */
type Airing = "crash" | "tune" | "break";

/** Makes a recording as a tuner would: MPEG-TS with a keyframe every `everyS`. */
function makeRecording(path: string, codec: Codec, everyS: number): void {
  const frames = everyS * FPS;
  const seconds = RECORDING_MS / 1_000;
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i", `color=c=black:s=64x36:r=30:d=${seconds}`],
      ...["-f", "lavfi", "-i", `sine=frequency=440:d=${seconds}`],
      "-vf",
      // Brightened small, because that filter is slow, and then scaled.
      `geq=lum='16+${LUMA_PER_SECOND}*T':cb=128:cr=128,scale=640x360`,
      ...(codec === "hevc"
        ? [
            ...["-c:v", "libx265", "-preset", "ultrafast", "-x265-params"],
            `keyint=${frames}:min-keyint=${frames}:scenecut=0:log-level=error`,
          ]
        : [
            ...["-c:v", "libx264", "-g", `${frames}`],
            ...["-keyint_min", `${frames}`, "-sc_threshold", "0"],
          ]),
      ...["-c:a", "aac", path],
    ],
    `FFmpeg could not generate the recording ${path}`,
  );
}

/** Airs one recording one way, and answers what a viewer decoded. */
async function air(
  path: string,
  airing: Airing,
  encoder: CurrentEncoder | undefined,
): Promise<readonly DecodedFrame[]> {
  const capturing = captureBroadcast(
    (at) =>
      airing === "break"
        ? [
            program("show", path, at, FAULT_AT_MS, FACTS),
            program("show", `${path}.clip.mkv`, at + FAULT_AT_MS, CLIP_MS, {
              position: 1,
              sourceFacts: FACTS.sourceFacts,
            }),
            program("show", path, at + FAULT_AT_MS + CLIP_MS, 20_000, {
              ...FACTS,
              position: 2,
              startOffsetMs: FAULT_AT_MS,
            }),
          ]
        : [program("show", path, at, RECORDING_MS, FACTS)],
    {
      tuneOffsetMs: TUNE_AT_MS,
      captureMs: FAULT_AT_MS + (airing === "break" ? CLIP_MS : 0) + 6_000,
      prepareLeadMs: 3_000,
      ...(encoder && { encoder }),
    },
  );
  if (airing === "crash") {
    await wait(FAULT_AT_MS - TUNE_AT_MS);
    signalFfmpegFor(path, "SIGSEGV");
  }
  return decodeCapture((await capturing).capture).frames;
}

/** The moment of the recording a frame shows. */
const momentOf = ({ brightness }: DecodedFrame): number =>
  (brightness - 16) / LUMA_PER_SECOND;

/** The farthest any frame is from the moment due at its place, starting from `fromS`. */
function farthestOffPlace(
  frames: readonly DecodedFrame[],
  fromS: number,
): number {
  const startsAt = frames[0]?.atS ?? 0;
  return Math.max(
    ...frames.map((frame) =>
      Math.abs(momentOf(frame) - fromS - (frame.atS - startsAt)),
    ),
  );
}

/**
 * Asserts that a recording with a keyframe every `everyS` airs from the right
 * picture when a viewer tunes in partway, when it comes back from a break, and
 * when its FFmpeg crashes on the air, with nothing skipped or shown broken.
 */
export async function expectRecordingInPlace(
  directory: string,
  {
    codec,
    everyS,
    encoder,
    airings = ["crash", "tune", "break"],
  }: {
    codec: Codec;
    everyS: number;
    encoder?: CurrentEncoder;
    airings?: readonly Airing[];
  },
): Promise<void> {
  const recording = join(directory, `${codec}-${everyS}.ts`);
  makeRecording(recording, codec, everyS);
  // All at once, each on its own copy, because a crash is sent by file name.
  await Promise.all(
    airings.map(async (airing) => {
      const path = join(directory, `${codec}-${everyS}-${airing}.ts`);
      await copyFile(recording, path);
      if (airing === "break") {
        makeTonedClip(`${path}.clip.mkv`, "color=c=white:s=640x360:r=30", {
          seconds: CLIP_MS / 1_000,
        });
      }
      const frames = await air(path, airing, encoder);
      const what = `${codec}, a keyframe every ${everyS} s, ${airing}`;

      const clipFrom = frames.findIndex(({ brightness }) => brightness > 220);
      const clipTo = frames.findLastIndex(({ brightness }) => brightness > 220);
      const before = clipFrom < 0 ? frames : frames.slice(0, clipFrom);
      const after = clipFrom < 0 ? [] : frames.slice(clipTo + 1);
      const cards = frames.filter(
        ({ brightness }) => brightness < DARKEST_RECORDING,
      );
      const shown = before.filter(
        ({ brightness }) => brightness >= DARKEST_RECORDING,
      );
      const off = farthestOffPlace(shown, (TUNE_AT_MS - BACKLOG_MS) / 1_000);
      console.info("[recording]", what, { off, cards: cards.length });

      expect(off, what).toBeLessThan(OFF_PLACE_S);
      // It is still on at the end, with six seconds aired since the fault.
      expect(frames.at(-1)?.brightness, what).toBeGreaterThan(
        16 + LUMA_PER_SECOND * (FAULT_AT_MS / 1_000 + 4),
      );
      if (airing === "crash") {
        expect(cards.length, what).toBeLessThan(MOST_CARD_FRAMES);
      } else {
        expect(cards, what).toEqual([]);
      }
      if (airing === "break") {
        expect(after.length, what).toBeGreaterThan(4 * FPS);
        expect(farthestOffPlace(after, FAULT_AT_MS / 1_000), what).toBeLessThan(
          OFF_PLACE_S,
        );
      }
    }),
  );
}
