// SPIKE (native canvas): can a session splice between items encoded at their
// own frame sizes and aspect ratios, same codec and audio layout, and still
// decode cleanly? Saves the capture for the browser and Plex legs.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SystemRuntime } from "../src/index.js";
import { FakePlayoutProvider } from "../src/testing/fake-playout-provider.js";
import { InMemoryTransitionCoordinator } from "../src/testing/in-memory-transition-coordinator.js";
import {
  CHANNEL,
  current,
  expectCleanDecode,
  ffmpegPath,
  program,
  runFfmpeg,
  startManager,
  wait,
} from "./real-ffmpeg.js";
import { spawnSync } from "node:child_process";

const ITEM_MS = 7_000;
const PREPARE_LEAD_MS = 3_000;
const CAPTURE_DIR = process.env.SPIKE_CAPTURE_DIR;

let fixtureDirectory: string;
let sdPath: string;
let hdPath: string;
let dvdPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-canvas-"));
  // A 4:3 SD cartoon-like source at 15 fps.
  sdPath = join(fixtureDirectory, "sd.mkv");
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i", "testsrc=s=640x480:r=15:d=8"],
      ...["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:d=8"],
      ...["-c:v", "libx264", "-c:a", "aac", sdPath],
    ],
    "FFmpeg could not generate the SD fixture",
  );
  // A 16:9 1080p source at 30 fps.
  hdPath = join(fixtureDirectory, "hd.mkv");
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30000/1001:d=8"],
      ...["-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:d=8"],
      ...["-c:v", "libx264", "-c:a", "aac", hdPath],
    ],
    "FFmpeg could not generate the HD fixture",
  );
  // An anamorphic 16:9 DVD-style source: 720x480 with a 32:27 sample aspect.
  dvdPath = join(fixtureDirectory, "dvd.mkv");
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i", "smptebars=s=1280x720:r=24000/1001:d=8"],
      ...["-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:d=8"],
      ...["-c:v", "libx264", "-c:a", "aac", dvdPath],
    ],
    "FFmpeg could not generate the DVD fixture",
  );
});

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

describe("SPIKE native frame rate", () => {
  it("splices 15 -> 29.97 -> 23.976 fps at native sizes and decodes cleanly", async () => {
    const runtime = new SystemRuntime();
    const startsAt = runtime.now();
    const sd = program("sd", sdPath, startsAt, ITEM_MS);
    const hd = program("hd", hdPath, startsAt + ITEM_MS, ITEM_MS);
    const dvd = program("dvd", dvdPath, startsAt + 2 * ITEM_MS, ITEM_MS);

    const provider = new FakePlayoutProvider();
    provider.enqueueCurrent(current(sd, startsAt));
    provider.enqueueCurrent(current(sd, startsAt));
    for (const item of [hd, dvd]) {
      provider.enqueueFollowing({
        status: "selected",
        channelId: CHANNEL,
        scheduleRevision: 7,
        items: [item],
      });
    }
    const coordinator = new InMemoryTransitionCoordinator(runtime);
    coordinator.setSchedule(CHANNEL, 7, [sd, hd, dvd]);
    const manager = startManager(runtime, {
      provider,
      coordinator,
      prepareLeadMs: PREPARE_LEAD_MS,
      nativeCanvas: true,
    });

    const subscription = await manager.subscribe(CHANNEL);
    const chunks: Buffer[] = [];
    const arrivals: number[] = [];
    subscription.stream.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      arrivals.push(runtime.now());
    });
    await wait(startsAt + 3 * ITEM_MS - 1_000 - runtime.now());
    subscription.close();
    await manager.shutdown();
    const capture = Buffer.concat(chunks);
    if (CAPTURE_DIR) {
      await writeFile(join(CAPTURE_DIR, "native-fps.ts"), capture);
    }

    expect(coordinator.calls.map((call) => call.candidate.cursor)).toEqual([
      { kind: "program", scheduleEntryId: "hd" },
      { kind: "program", scheduleEntryId: "dvd" },
    ]);
    // Delivery around each boundary never paused for a cold start.
    for (const boundaryAt of [startsAt + ITEM_MS, startsAt + 2 * ITEM_MS]) {
      const around = arrivals.filter(
        (at) => at >= boundaryAt - 1_000 && at <= boundaryAt + 3_000,
      );
      let longestGapMs = 0;
      for (let index = 1; index < around.length; index += 1) {
        longestGapMs = Math.max(
          longestGapMs,
          (around[index] ?? 0) - (around[index - 1] ?? 0),
        );
      }
      expect(longestGapMs).toBeLessThan(700);
    }

    const analysis = runFfmpeg(
      [
        ...["-i", "pipe:0", "-map", "0:v:0", "-map", "0:a:0"],
        // Keep the input time base: the null muxer otherwise takes the
        // first segment's 15 fps as its clock and 29.97 fps frames collide.
        ...["-enc_time_base", "-1"],
        ...["-af", "silencedetect=d=0.5", "-f", "null", "-"],
      ],
      "FFmpeg could not decode the native-canvas capture",
      capture,
    );
    expect(analysis).not.toMatch(/silence_start/);
    expectCleanDecode(analysis);

    // The frame sizes the capture actually carries, in order of appearance.
    const frames = spawnSync(
      ffmpegPath.replace(/ffmpeg(\.exe)?$/, "ffprobe$1"),
      [
        ...["-v", "error", "-select_streams", "v:0", "-show_frames"],
        ...["-show_entries", "frame=width,height,pts_time", "-of", "json"],
        "pipe:0",
      ],
      { input: capture, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    const sizes: string[] = [];
    const intervals = new Map<string, Map<string, number>>();
    let prevPts: number | undefined;
    let lastPts = -Infinity;
    let backwards = 0;
    const decoded = (
      JSON.parse(frames.stdout) as {
        frames: { width: number; height: number; pts_time: string }[];
      }
    ).frames;
    for (const frame of decoded) {
      const size = `${frame.width}x${frame.height}`;
      if (sizes.at(-1) !== size) sizes.push(size);
      if (prevPts !== undefined) {
        const step = (Number(frame.pts_time) - prevPts).toFixed(4);
        const bySize = intervals.get(size) ?? new Map<string, number>();
        bySize.set(step, (bySize.get(step) ?? 0) + 1);
        intervals.set(size, bySize);
      }
      prevPts = Number(frame.pts_time);
      const ptsValue = Number(frame.pts_time);
      if (ptsValue < lastPts) backwards += 1;
      lastPts = ptsValue;
    }
    console.log(
      "frame sizes in order:",
      sizes.join(" -> "),
      "| frames:",
      decoded.length,
      "| backward pts:",
      backwards,
    );
    expect(sizes).toEqual(["640x480", "1920x1080", "1280x720"]);
    for (const [size, bySize] of intervals) {
      console.log(
        size,
        "frame intervals:",
        [...bySize.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([step, n]) => `${step}s x${n}`)
          .join(", "),
      );
    }
    expect(backwards).toBe(0);
  }, 60_000);
});
