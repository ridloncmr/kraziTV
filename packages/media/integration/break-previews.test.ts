import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeProcessSpawner, type ProcessSpawner } from "@krazitv/process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BreakPreviewer } from "../src/break-detection/previews/break-previewer.js";
import { readFfmpegReport } from "../src/break-detection/decoding/read-ffmpeg-report.js";
import { runFfmpegDecode } from "../src/break-detection/decoding/run-ffmpeg-decode.js";
import { ffmpegProcesses } from "../src/testing/ffmpeg-processes.js";
import { ffmpegPath, runFfmpeg } from "../src/testing/run-ffmpeg.js";

/**
 * When the fixtures go from black and silent to white and loud. Their
 * keyframes are 10 seconds apart, so no seek lands on it by luck.
 */
const CHANGE_MS = 25_000;
const LENGTH_MS = 40_000;
const TEST_TIMEOUT_MS = 60_000;

const tools = { ffmpegPath, spawner: new NodeProcessSpawner() };
let fixtureDirectory: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-previews-"));
  const change = `gte(t,${CHANGE_MS / 1_000})`;
  const length = `d=${LENGTH_MS / 1_000}`;
  runFfmpeg([
    // The pixel shape of a widescreen DVD.
    ...["-f", "lavfi", "-i", `color=black:s=720x480:r=10:${length}`],
    ...["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:${length}`],
    ...["-vf", `drawbox=c=white:t=fill:enable='${change}',setsar=32/27`],
    ...["-af", `volume=0:enable='not(${change})'`],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"],
    ...["-g", "100", "-sc_threshold", "0", "-c:a", "ac3", "-ac", "6"],
    fixture("show.mkv"),
  ]);
  for (const [name, streams] of [
    ["show.ts", "0"],
    ["silent.mkv", "0:v"],
  ]) {
    runFfmpeg([
      ...["-i", fixture("show.mkv"), "-map", streams, "-c", "copy"],
      fixture(name),
    ]);
  }
  runFfmpeg([
    ...["-t", "10", "-i", fixture("show.mkv"), "-i", fixture("show.mkv")],
    ...["-map", "0:v", "-map", "1:a", "-c", "copy", fixture("sound-on.mkv")],
  ]);
}, 120_000);

afterAll(async () => {
  if (fixtureDirectory) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

describe("BreakPreviewer on real FFmpeg", { timeout: TEST_TIMEOUT_MS }, () => {
  it.each(["show.mkv", "show.ts"])(
    "shows the frame at each instant of %s in its real shape",
    async (name) => {
      const before = await frame(name, CHANGE_MS - 100);
      const after = await frame(name, CHANGE_MS);

      expect(await brightness(before)).toBeLessThan(20);
      expect(await brightness(after)).toBeGreaterThan(235);
      const [size] = await report(before, /Video: mjpeg/);
      expect(size).toContain("640x360");
    },
  );

  it.each(["show.mkv", "show.ts"])(
    "plays across an instant of %s with picture and sound together",
    async (name) => {
      const clip = await makeClip(name, CHANGE_MS - 5_000, CHANGE_MS + 5_000);

      expect(Math.abs((await lengthMs(clip)) - 10_000)).toBeLessThan(200);
      const [streams, change] = [
        await report(clip, /Stream #/),
        await report(clip, /black_end|silence_end/),
      ];
      expect(streams).toEqual([
        expect.stringMatching(/Video: h264.*yuv420p.*640x360/),
        expect.stringMatching(/Audio: aac.*stereo/),
      ]);
      const seconds = change.map((line) =>
        Number(/(?:black|silence)_end:\s*([\d.]+)/.exec(line)?.[1]),
      );
      expect(seconds).toHaveLength(2);
      for (const at of seconds) expect(Math.abs(at - 5)).toBeLessThan(0.1);
      expect(Math.abs(seconds[0] - seconds[1])).toBeLessThan(0.1);
    },
  );

  it("plays a file with no sound, and only what is left near its end", async () => {
    const clip = await makeClip(
      "silent.mkv",
      LENGTH_MS - 3_000,
      LENGTH_MS + 5_000,
    );

    expect(Math.abs((await lengthMs(clip)) - 3_000)).toBeLessThan(200);
    expect(await report(clip, /Stream #/)).toHaveLength(1);
  });

  it.each([
    // After the last frame, but still within the file's length.
    ["silent.mkv", LENGTH_MS - 50],
    ["show.ts", LENGTH_MS + 1_000],
  ])(
    "refuses a clip of %s with nothing left at %i ms",
    async (name, fromMs) => {
      await expect(makeClip(name, fromMs, fromMs + 5_000)).rejects.toThrow(
        "Output file is empty",
      );
    },
  );

  it("plays the sound that goes on after the picture ends", async () => {
    const clip = await makeClip("sound-on.mkv", CHANGE_MS, CHANGE_MS + 5_000);

    // FFmpeg cannot decode the picture's stream, which has no frames.
    expect(Math.abs((await lengthMs(clip, "0:a")) - 5_000)).toBeLessThan(200);
  });

  it("leaves no FFmpeg process when its viewer leaves", async () => {
    const viewer = new AbortController();
    let runningAtStop: string[] = [];
    const spawner: ProcessSpawner = {
      // Leaves at the first bytes, with most of the clip still to make.
      spawn: (request) => {
        const child = tools.spawner.spawn(request);
        child.stdout.once("data", () => {
          runningAtStop = ffmpegProcesses(fixtureDirectory);
          viewer.abort();
        });
        return child;
      },
    };

    await expect(
      new BreakPreviewer({ ffmpegPath, spawner }).clip(
        fixture("show.mkv"),
        { startMs: 0, endMs: LENGTH_MS },
        viewer.signal,
      ),
    ).resolves.toBeUndefined();

    expect(runningAtStop).toHaveLength(1);
    expect(ffmpegProcesses(fixtureDirectory)).toEqual([]);
  });
});

/** Where this suite keeps one file. */
function fixture(name: string): string {
  return join(fixtureDirectory, name);
}

/** Makes one frame of a fixture, and returns where it is saved. */
async function frame(name: string, atMs: number): Promise<string> {
  const picture = await new BreakPreviewer(tools).frame(
    fixture(name),
    atMs,
    new AbortController().signal,
  );
  return save(`${name}-${atMs}.jpg`, picture);
}

/** Makes one clip of a fixture, and returns where it is saved. */
async function makeClip(
  name: string,
  startMs: number,
  endMs: number,
): Promise<string> {
  const clip = await new BreakPreviewer(tools).clip(
    fixture(name),
    { startMs, endMs },
    new AbortController().signal,
  );
  return save(`${name}-${startMs}.mp4`, clip);
}

/** Saves a preview so FFmpeg can read it back. */
async function save(name: string, preview: Buffer | undefined) {
  if (preview === undefined) throw new Error("The preview was stopped");
  await writeFile(fixture(name), preview);
  return fixture(name);
}

/** The average brightness of a picture, from 0 for black to 255. */
async function brightness(path: string): Promise<number | undefined> {
  const pixel = await decode([
    ...["-i", path, "-vf", "scale=1:1:flags=area,format=gray"],
    ...["-f", "rawvideo", "-"],
  ]);
  return pixel?.[0];
}

/** How long some streams play for, as FFmpeg counts it by decoding them. */
async function lengthMs(path: string, streams = "0"): Promise<number> {
  const progress = await decode([
    ...["-i", path, "-map", streams],
    ...["-progress", "pipe:1", "-f", "null", "-"],
  ]);
  return Number(/.*out_time_us=(\d+)/s.exec(String(progress))?.[1]) / 1_000;
}

/** Runs FFmpeg to its end and returns its stdout. */
function decode(args: string[]): Promise<Buffer | undefined> {
  return runFfmpegDecode(args, tools, new AbortController(), {});
}

/** The lines matching a pattern that FFmpeg says about a file it only reads. */
async function report(path: string, pattern: RegExp): Promise<string[]> {
  const isInput = (line: string) => !line.includes("wrapped_avframe");
  const lines = await readFfmpegReport(
    [
      ...["-nostats", "-i", path, "-vf", "blackdetect=d=0.1"],
      ...["-af", "silencedetect=n=-45dB:d=0.3", "-f", "null", "-"],
    ],
    (line) => pattern.test(line) && isInput(line) && !line.includes("pcm_"),
    tools,
    new AbortController(),
  );
  return (lines ?? []).filter((line) => !line.includes(" -> "));
}
