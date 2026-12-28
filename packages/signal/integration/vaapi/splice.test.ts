// Opt-in check that broadcasts encoded on the graphics chip splice with software cards.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createFfmpegSignalPackager,
  DEFAULT_BROADCAST_PROFILE,
  SystemRuntime,
  type BroadcastProfile,
  type SignalLogger,
  type SignalPackager,
  type SignalPlayoutItem,
} from "../../src/index.js";
import { offAirSignalItem } from "../../src/testing/off-air-signal-item.js";
import {
  programSignalItem,
  type ProgramSignalItem,
} from "../../src/testing/program-signal-item.js";
import { RecordingLogger } from "../../src/testing/recording-logger.js";
import { listRenderNodes } from "../../src/video-encoder/render-nodes.js";
import {
  decodeCapture,
  expectSteadyRate,
  groupBySize,
} from "../captured-frames.js";
import { decodedLayouts, soundSpans } from "../captured-sound.js";
import {
  ffmpegPath,
  makeTonedClip,
  runFfmpeg,
  silentLogger,
  TONE_IN_EVERY_SPEAKER,
  videoFacts,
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
    const pattern = `testsrc2=s=${size.width}x${size.height}:r=${frameRate.num}/${frameRate.den}`;
    makeTonedClip(clipPath(clip), pattern, { seconds: 12 });
  }
});

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

const clipPath = ({ size }: Clip): string =>
  join(directory, `${size.width}.mkv`);

/**
 * Makes a recording as a TV tuner leaves one: MPEG-TS that changes from
 * widescreen to 4:3 after two seconds, then to 10-bit color after four. Its sound never breaks,
 * so the parts' own is replaced: joined, it would overlap at each change.
 */
async function makeChangingRecording(): Promise<string> {
  const parts = [
    { size: "1280x720", pixelFormat: "yuv420p" },
    { size: "640x480", pixelFormat: "yuv420p" },
    { size: "640x480", pixelFormat: "yuv420p10le" },
  ].map(({ size, pixelFormat }, index) => {
    const path = join(directory, `part-${index}.ts`);
    makeTonedClip(
      path,
      `testsrc2=s=${size}:r=30`,
      { seconds: 2 },
      ...["-pix_fmt", pixelFormat],
    );
    return path;
  });
  const list = join(directory, "parts.txt");
  await writeFile(
    list,
    parts.map((path) => `file '${path}'\nduration 2\n`).join(""),
  );
  const recording = join(directory, "recording.ts");
  runFfmpeg(
    [
      ...["-y", "-f", "concat", "-safe", "0", "-i", list],
      ...["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:d=6"],
      ...["-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac"],
      recording,
    ],
    "FFmpeg could not join the changing recording",
  );
  return recording;
}

/** A program airing a clip at the clip's own size and rate. */
const programOf = (
  clip: Clip,
  overrides: Partial<ProgramSignalItem>,
): ProgramSignalItem =>
  programSignalItem({
    mediaPath: clipPath(clip),
    sourceFacts: videoFacts(clip.size.width, clip.size.height, {
      frameRate: clip.frameRate,
    }),
    ...overrides,
  });

const packagerOn = (
  logger: SignalLogger = silentLogger,
  renderNode = device,
): SignalPackager => {
  const runtime = new SystemRuntime();
  return createFfmpegSignalPackager({
    ffmpegPath,
    logger,
    timers: runtime,
    clock: runtime,
    currentEncoder: () => ({
      hardware: { name: "h264_vaapi", device: renderNode },
      maxCeiling: 1080,
    }),
  });
};

/** The item as the schedule would hand it over, airing in `delayMs`. */
const dueIn = (item: SignalPlayoutItem, delayMs: number): SignalPlayoutItem =>
  item.kind === "program"
    ? { ...item, airsAt: Date.now() + Math.round(delayMs) }
    : item;

/** Airs the items back to back, each committed when the one before it is due to end. */
async function broadcast(
  packager: SignalPackager,
  items: readonly { item: SignalPlayoutItem; airtimeMs: number }[],
  profile: BroadcastProfile = DEFAULT_BROADCAST_PROFILE,
): Promise<Buffer> {
  const [first, ...rest] = items;
  if (first === undefined) throw new Error("Nothing to broadcast");
  let boundaryAt = performance.now();
  const session = packager.start(dueIn(first.item, 0), profile);
  const chunks: Buffer[] = [];
  session.output.on("data", (chunk: Buffer) => chunks.push(chunk));
  await session.ready;
  boundaryAt += first.airtimeMs;
  for (const { item, airtimeMs } of rest) {
    await wait(boundaryAt - LEAD_MS - performance.now());
    const preparation = await session.prepare(
      dueIn(item, boundaryAt - performance.now()),
    );
    await wait(boundaryAt - performance.now());
    preparation.commit();
    boundaryAt += airtimeMs;
  }
  await wait(boundaryAt - performance.now());
  await session.stop();
  return Buffer.concat(chunks);
}

describe("real VAAPI broadcast", () => {
  it("splices a program to a software card to a program of another size and rate", async () => {
    const logger = new RecordingLogger();
    const capture = await broadcast(packagerOn(logger), [
      // Joined in progress, so its first seconds burst as a tune's do. It airs
      // for nine seconds because a boundary soon after a tune cuts whatever a
      // busy graphics chip has not encoded yet (ADR 0018).
      {
        item: programOf(FILM_CLIP, {
          mediaOffsetMs: 2_000,
          playDurationMs: 9_000,
        }),
        airtimeMs: 9_000,
      },
      {
        item: offAirSignalItem({ airtimeMs: 4_000 }),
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

    const { frames } = decodeCapture(capture);
    const [filmAndCard, tv, ...others] = groupBySize(frames);
    expect(others).toEqual([]);
    expect(filmAndCard?.size).toBe("1920x802");
    expect(tv?.size).toBe("640x480");
    const beforeTv = filmAndCard?.frames ?? [];
    // The card keeps the film's size, and is black but for its text.
    const cardAt = beforeTv.findIndex(({ brightness }) => brightness < 30);
    const aired = {
      film: beforeTv.slice(0, cardAt),
      card: beforeTv.slice(cardAt),
      tv: tv?.frames ?? [],
    };
    // Fails on a frame or keyframe lost inside an item.
    expectSteadyRate(aired.film, 24_000 / 1_001);
    expectSteadyRate(aired.card, 24_000 / 1_001);
    expectSteadyRate(aired.tv, 30);
    // So a short count is an item cut early. For the film, first look for other
    // programs using the chip: it must encode 11 seconds in the 9 it airs for.
    const keyframeCounts = Object.fromEntries(
      Object.entries(aired).map(([name, itemFrames]) => [
        name,
        itemFrames.filter(({ isKeyframe }) => isKeyframe).length,
      ]),
    );
    expect(keyframeCounts).toEqual({ film: 11, card: 4, tv: 4 });
    // Neither splice leaves the viewer without a new picture for long.
    const steps = frames
      .slice(1)
      .map(({ atS }, index) => atS - (frames[index]?.atS ?? 0));
    expect(Math.max(...steps)).toBeLessThan(0.5);
  }, 60_000);

  it("airs both the first item and a prepared one in software on a render node that does not exist", async () => {
    const logger = new RecordingLogger();
    const capture = await broadcast(
      packagerOn(logger, "/dev/dri/renderD-missing"),
      [
        {
          item: programOf(FILM_CLIP, {
            mediaOffsetMs: 4_000,
            playDurationMs: 4_000,
          }),
          airtimeMs: 4_000,
        },
        {
          item: programOf(TV_CLIP, {
            scheduleEntryId: "entry-2",
            playDurationMs: 4_000,
          }),
          airtimeMs: 4_000,
        },
      ],
    );

    // Each item is retried once, and no card airs.
    expect(logger.warns).toMatchObject(
      ["entry-1", "entry-2"].map((scheduleEntryId) => ({
        message: "signal_item_retried_in_software",
        context: { scheduleEntryId },
      })),
    );
    const { analysis, frames } = decodeCapture(capture);
    expect([...new Set(frames.map(({ size }) => size))]).toEqual([
      "1920x802",
      "640x480",
    ]);
    // A card is silent, and the clips never are.
    expect(analysis).not.toMatch(/silence_start/);
  }, 60_000);

  it("keeps a surround channel in 5.1 when its items are retried in software", async () => {
    const surroundPath = join(directory, "surround.mkv");
    makeTonedClip(
      surroundPath,
      "testsrc2=s=640x480:r=30",
      { seconds: 6 },
      ...TONE_IN_EVERY_SPEAKER,
    );
    const logger = new RecordingLogger();
    const capture = await broadcast(
      packagerOn(logger, "/dev/dri/renderD-missing"),
      [
        {
          item: programOf(TV_CLIP, {
            mediaPath: surroundPath,
            playDurationMs: 4_000,
          }),
          airtimeMs: 4_000,
        },
        // Its one channel of sound plays from the center speaker alone.
        {
          item: programOf(FILM_CLIP, {
            scheduleEntryId: "entry-2",
            playDurationMs: 4_000,
          }),
          airtimeMs: 4_000,
        },
      ],
      { ...DEFAULT_BROADCAST_PROFILE, sound: "surround" },
    );

    expect(logger.warns).toMatchObject(
      ["entry-1", "entry-2"].map((scheduleEntryId) => ({
        message: "signal_item_retried_in_software",
        context: { scheduleEntryId },
      })),
    );
    // A card is silent, and one of the clips is always heard in the center.
    expect(decodeCapture(capture).analysis).not.toMatch(/silence_start/);
    expect(new Set(decodedLayouts(capture))).toEqual(new Set(["6 5.1"]));
    // The back speakers carry the 5.1 item from its start, and nothing after it.
    const [back, ...laterBack] = soundSpans(capture, "BL");
    expect(laterBack).toEqual([]);
    expect(back?.from).toBeLessThan(0.1);
    expect(back?.to).toBeGreaterThan(2.5);
    expect(back?.to).toBeLessThan(5);
  }, 60_000);

  it("runs a black tail to the end of its airtime at the program's size", async () => {
    const capture = await broadcast(packagerOn(), [
      {
        item: programOf(TV_CLIP, { playDurationMs: 2_000, blackTailMs: 4_000 }),
        airtimeMs: 7_500,
      },
    ]);

    const { frames } = decodeCapture(capture);
    expect(new Set(frames.map(({ size }) => size))).toEqual(
      new Set(["640x480"]),
    );
    // Thirty frames a second for six seconds, give or take encoder edges.
    expect(Math.abs(frames.length - 180)).toBeLessThan(10);
  }, 60_000);

  it("keeps airing a recording whose picture changes size and pixel format partway", async () => {
    const recording = await makeChangingRecording();
    const logger = new RecordingLogger();
    const capture = await broadcast(packagerOn(logger), [
      {
        item: programSignalItem({
          mediaPath: recording,
          sourceFacts: videoFacts(1_280, 720),
          playDurationMs: 6_000,
        }),
        airtimeMs: 7_500,
      },
    ]);

    // A failed process warns, and a stand-in then covers the rest.
    expect(logger.warns).toEqual([]);
    const { frames } = decodeCapture(capture);
    expect(new Set(frames.map(({ size }) => size))).toEqual(
      new Set(["1280x720"]),
    );
    // Thirty frames a second for all six seconds, give or take encoder edges.
    expect(Math.abs(frames.length - 180)).toBeLessThan(10);
  }, 60_000);
});
