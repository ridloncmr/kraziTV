// Opt-in check that broadcasts encoded on the graphics chip splice with software cards.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createFfmpegSignalPackager,
  DEFAULT_BROADCAST_PROFILE,
  SystemRuntime,
  type SignalLogger,
  type SignalPackager,
  type SignalPlayoutItem,
} from "../../src/index.js";
import { fillerSignalItem } from "../../src/testing/filler-signal-item.js";
import {
  programSignalItem,
  type ProgramSignalItem,
} from "../../src/testing/program-signal-item.js";
import { RecordingLogger } from "../../src/testing/recording-logger.js";
import { listRenderNodes } from "../../src/video-encoder/render-nodes.js";
import {
  expectCleanDecode,
  ffmpegPath,
  runFfmpeg,
  silentLogger,
  wait,
} from "../real-ffmpeg.js";

/** How long before its commit each item is prepared. */
const LEAD_MS = 2_000;

const FILM_CLIP = {
  size: { width: 1920, height: 802 },
  frameRate: { num: 24_000, den: 1_001 },
};
const TV_CLIP = {
  size: { width: 640, height: 480 },
  frameRate: { num: 30, den: 1 },
};
type Clip = typeof FILM_CLIP;

let directory: string;
let device: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:vaapi");
  const [node] = await listRenderNodes();
  if (node === undefined) throw new Error("test:vaapi needs a render node");
  device = node;
  directory = await mkdtemp(join(tmpdir(), "krazitv-vaapi-splice-"));
  for (const clip of [FILM_CLIP, TV_CLIP]) {
    const { size, frameRate } = clip;
    const pattern = `testsrc2=s=${size.width}x${size.height}:r=${frameRate.num}/${frameRate.den}:d=12`;
    runFfmpeg(
      [
        ...["-y", "-f", "lavfi", "-i", pattern],
        ...["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:d=12"],
        ...["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"],
        ...["-c:a", "aac", clipPath(clip)],
      ],
      "FFmpeg could not generate the VAAPI splice fixture",
    );
  }
});

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

const clipPath = ({ size }: Clip): string =>
  join(directory, `${size.width}.mkv`);

/** A program airing a clip at the clip's own size and rate. */
const programOf = (
  clip: Clip,
  overrides: Partial<ProgramSignalItem>,
): ProgramSignalItem =>
  programSignalItem({
    mediaPath: clipPath(clip),
    sourceFacts: {
      video: {
        codec: "h264",
        ...clip.size,
        sampleAspectRatio: { num: 1, den: 1 },
        fieldOrder: "progressive",
        fieldOrderSource: "header",
        frameRate: clip.frameRate,
      },
      audio: null,
    },
    ...overrides,
  });

const packagerOn = (logger: SignalLogger = silentLogger): SignalPackager => {
  const runtime = new SystemRuntime();
  return createFfmpegSignalPackager({
    ffmpegPath,
    logger,
    timers: runtime,
    clock: runtime,
    currentEncoder: () => ({
      hardware: { name: "h264_vaapi", device },
      maxCeiling: 1080,
    }),
  });
};

/** Airs the items back to back, each committed when the one before it is due to end. */
async function broadcast(
  packager: SignalPackager,
  items: readonly { item: SignalPlayoutItem; airtimeMs: number }[],
): Promise<Buffer> {
  const [first, ...rest] = items;
  if (first === undefined) throw new Error("Nothing to broadcast");
  let boundaryAt = performance.now();
  const session = packager.start(first.item, DEFAULT_BROADCAST_PROFILE);
  const chunks: Buffer[] = [];
  session.output.on("data", (chunk: Buffer) => chunks.push(chunk));
  await session.ready;
  boundaryAt += first.airtimeMs;
  for (const { item, airtimeMs } of rest) {
    await wait(boundaryAt - LEAD_MS - performance.now());
    const preparation = await session.prepare(item);
    await wait(boundaryAt - performance.now());
    preparation.commit();
    boundaryAt += airtimeMs;
  }
  await wait(boundaryAt - performance.now());
  await session.stop();
  return Buffer.concat(chunks);
}

/** The size and time of every frame decoded, and whether it is a keyframe. */
function decodedFrames(
  capture: Buffer,
): { size: string; at: number; key: boolean }[] {
  const analysis = runFfmpeg(
    [
      ...["-i", "pipe:0", "-map", "0:v:0", "-map", "0:a:0"],
      // Each frame keeps its own size and MPEG-TS time. The null output would
      // otherwise scale to the first item's size and round to its frame rate.
      ...["-autoscale", "0", "-enc_time_base:v", "1:90000"],
      ...["-vf", "showinfo", "-f", "null", "-"],
    ],
    "FFmpeg could not decode the VAAPI capture",
    capture,
  );
  expectCleanDecode(analysis);
  return [
    ...analysis.matchAll(/pts_time:([\d.]+).*? s:(\d+x\d+) .*?iskey:([01])/g),
  ].map(([, at, size, key]) => ({
    at: Number(at),
    size: size ?? "",
    key: key === "1",
  }));
}

describe("real VAAPI broadcast", () => {
  it("splices a program to a software card to a program of another size and rate", async () => {
    const logger = new RecordingLogger();
    const capture = await broadcast(packagerOn(logger), [
      // Joined in progress, so its first seconds burst as a tune's do.
      {
        item: programOf(FILM_CLIP, {
          mediaOffsetMs: 4_000,
          playDurationMs: 4_000,
        }),
        airtimeMs: 4_000,
      },
      {
        item: fillerSignalItem({ airtimeMs: 4_000 }),
        airtimeMs: 4_000,
      },
      {
        item: programOf(TV_CLIP, {
          scheduleEntryId: "entry-2",
          playDurationMs: 4_000,
        }),
        airtimeMs: 4_000,
      },
    ]);

    // Nothing fell back to a stand-in on the way.
    expect(logger.warns).toEqual([]);
    const planned = logger.infos.filter(
      ({ message }) => message === "signal_item_planned",
    );
    expect(planned.map(({ context }) => context)).toMatchObject([
      { video: { encoder: "h264_vaapi", device } },
      { video: { encoder: "libx264" } },
      { video: { encoder: "h264_vaapi", device } },
    ]);

    const frames = decodedFrames(capture);
    expect([...new Set(frames.map(({ size }) => size))]).toEqual([
      "1920x802",
      "640x480",
    ]);
    const keyframes = frames.filter(({ key }) => key).map(({ at }) => at);
    const gaps = keyframes.slice(1).map((at, i) => at - (keyframes[i] ?? 0));
    // Four seconds of burst, then twelve on air.
    expect(keyframes.length).toBeGreaterThanOrEqual(14);
    // Only the two splices break the cadence: a commit may cut a second short,
    // and leaves out the frames x264 had not finished.
    expect(
      gaps.filter((gap) => Math.abs(gap - 1) > 0.05).length,
    ).toBeLessThanOrEqual(2);
    expect(Math.max(...gaps)).toBeLessThan(1.6);
  }, 60_000);

  it("runs a black tail to the end of its airtime at the program's size", async () => {
    const capture = await broadcast(packagerOn(), [
      {
        item: programOf(TV_CLIP, { playDurationMs: 2_000, blackTailMs: 4_000 }),
        airtimeMs: 7_500,
      },
    ]);

    const frames = decodedFrames(capture);
    expect(new Set(frames.map(({ size }) => size))).toEqual(
      new Set(["640x480"]),
    );
    // Thirty frames a second for six seconds, give or take encoder edges.
    expect(Math.abs(frames.length - 180)).toBeLessThan(10);
  }, 60_000);
});
