// Proof that a generated clip comes out as described: its length, words, color, and sound.
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { GeneratedClip } from "../src/generated-clips/contracts.js";
import {
  BUILT_IN_BACKGROUNDS,
  BUILT_IN_MUSIC,
  createClipRenderer,
} from "../src/index.js";
import { generatedClip } from "../src/testing/generated-clip.js";
import { decodeCapture } from "./captured-frames.js";
import { soundSpans } from "./captured-sound.js";
import {
  childrenMatching,
  ffmpegPath,
  fontFile,
  makeTonedClip,
  runFfmpeg,
  silentLogger,
  wait,
} from "./real-ffmpeg.js";

const renderer = createClipRenderer({
  ffmpegPath,
  fontFile,
  logger: silentLogger,
});

/** Pure red in BT.709: its brightness and both color differences. */
const RED = [63, 102, 240];
const NO_WORDS = { name: "", lines: [] };

let folder: string;
let rendered = 0;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  folder = await mkdtemp(join(tmpdir(), "krazitv-generated-clip-"));
});

afterAll(async () => {
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

const render = async (
  overrides: Partial<GeneratedClip>,
): Promise<{ file: string; bytes: Buffer }> => {
  const file = join(folder, `clip-${(rendered += 1)}.mp4`);
  await renderer.render(
    generatedClip(overrides),
    file,
    new AbortController().signal,
  );
  return { file, bytes: await readFile(file) };
};

/** What the first frame of a clip holds in one part of it, as `[Y, U, V]`, and its color tag. */
const colorOf = (file: string, part = "64:64:0:0") => {
  const report = runFfmpeg(
    [
      ...["-i", file, "-map", "0:v:0", "-frames:v", "1"],
      ...["-vf", `crop=${part},showinfo`, "-f", "null", "-"],
    ],
    "FFmpeg could not read the clip's color",
  );
  return {
    mean: /mean:\[(\d+) (\d+) (\d+)/.exec(report)?.slice(1).map(Number) ?? [],
    tag: /color_space:(\S+)/.exec(report)?.[1],
  };
};

/** The box around everything bright in a clip on a black background. */
const wordsBox = (file: string) => {
  const report = runFfmpeg(
    [
      ...["-i", file, "-map", "0:v:0"],
      ...["-vf", "cropdetect=limit=40:round=2:skip=0", "-f", "null", "-"],
    ],
    "FFmpeg could not find the words",
  );
  const [left = NaN, right = NaN, top = NaN, bottom = NaN] = (
    [...report.matchAll(/x1:(-?\d+) x2:(-?\d+) y1:(-?\d+) y2:(-?\d+)/g)]
      .at(-1)
      ?.slice(1) ?? []
  ).map(Number);
  return { left, right, top, bottom };
};

describe("a generated clip", () => {
  it.each(BUILT_IN_BACKGROUNDS)(
    "over $name is 1080p at 30 fps and exactly as long as asked",
    async (background) => {
      const { bytes } = await render({
        background,
        musicFile: BUILT_IN_MUSIC[0]?.file ?? null,
        lengthMs: 3_000,
      });
      const { frames } = decodeCapture(bytes);

      expect(frames).toHaveLength(90);
      expect(new Set(frames.map(({ size }) => size))).toEqual(
        new Set(["1920x1080"]),
      );
    },
    120_000,
  );

  it("repeats a file shorter than itself, whatever its shape", async () => {
    const source = join(folder, "short.mkv");
    makeTonedClip(source, "testsrc=s=640x480:r=25", { seconds: 2 });
    const { bytes } = await render({
      background: { kind: "media", file: source, durationMs: 2_000 },
      lengthMs: 5_000,
    });

    const { frames, analysis } = decodeCapture(bytes);
    expect(frames).toHaveLength(150);
    // The file's own tone is never heard.
    expect(analysis).toMatch(/silence_start: 0/);
    expect(soundSpans(bytes, "FL")).toEqual([]);
  }, 60_000);

  it.each(BUILT_IN_MUSIC)(
    "plays $name to its end, fading out",
    async ({ file: musicFile }) => {
      const { bytes } = await render({ musicFile, lengthMs: 15_000 });

      const { analysis } = decodeCapture(bytes);
      expect(analysis).not.toMatch(/silence_start: [0-9]\b/);
    },
    60_000,
  );

  it("falls silent after music shorter than itself", async () => {
    const musicFile = join(folder, "short.m4a");
    runFfmpeg(
      ["-f", "lavfi", "-i", "sine=frequency=440:d=2", musicFile],
      "FFmpeg could not make the music",
    );
    const { bytes } = await render({ musicFile, lengthMs: 5_000 });

    expect(decodeCapture(bytes).frames).toHaveLength(150);
    const spans = soundSpans(bytes, "FL");
    expect(spans).toHaveLength(1);
    expect(spans[0]?.to).toBeCloseTo(2, 0);
  }, 60_000);

  it.each([
    ["40 words", "seventeen ".repeat(40)],
    ["wide letters", "W".repeat(200)],
    ["characters FFmpeg's filters read", `a'b"c:d\\e,f;g[h]i%{pts}j%k=l#m`],
    ["emoji and other scripts", "Привет 今夜 مرحبا नमस्ते 👨‍👩‍👧 é"],
    ["a line break and a control character", "one\r\ntwo\u0007three"],
  ])(
    "keeps %s inside the frame",
    async (_label, words) => {
      const { file } = await render({
        background: { kind: "color", color: "black" },
        name: words,
        lines: [words, words],
        lengthMs: 3_000,
      });
      const { left, right, top, bottom } = wordsBox(file);

      expect(left).toBeGreaterThan(20);
      expect(right).toBeLessThan(1_900);
      expect(top).toBeGreaterThan(100);
      expect(bottom).toBeLessThan(980);
      // Centered, but for what a letter's own edges take.
      expect(Math.abs(left + right - 1_920)).toBeLessThan(60);
    },
    60_000,
  );

  it("keeps a red background red", async () => {
    const source = join(folder, "red-hd.mkv");
    makeTonedClip(
      source,
      "color=c=red:s=1280x720:r=30,format=gbrp,scale=out_color_matrix=bt709,format=yuv420p",
      { seconds: 2 },
    );
    const backgrounds: GeneratedClip["background"][] = [
      { kind: "color", color: "#ff0000" },
      { kind: "media", file: source, durationMs: 2_000 },
    ];
    for (const background of backgrounds) {
      const { file } = await render({
        ...NO_WORDS,
        background,
        lengthMs: 3_000,
      });
      const { mean, tag } = colorOf(file);

      expect(tag).toBe("bt709");
      RED.forEach((expected, plane) =>
        expect(Math.abs((mean[plane] ?? NaN) - expected)).toBeLessThan(4),
      );
    }
  }, 60_000);

  it("leaves nothing behind when it is cancelled", async () => {
    const cancelled = join(folder, "cancelled");
    const file = `${cancelled}.mp4`;
    const cancel = new AbortController();
    const rendering = renderer.render(
      generatedClip({ background: { kind: "static" }, lengthMs: 15_000 }),
      file,
      cancel.signal,
    );
    rendering.catch(() => {});
    await wait(1_000);
    expect(childrenMatching(cancelled)).toHaveLength(1);
    cancel.abort(new Error("cancelled"));

    await expect(rendering).rejects.toThrow("cancelled");
    expect(childrenMatching(cancelled)).toEqual([]);
    expect(
      (await readdir(folder)).filter((name) => name.startsWith("cancelled")),
    ).toEqual([]);
  }, 60_000);

  it("says a file it cannot read is at fault, and FFmpeg when it is missing", async () => {
    const clip = generatedClip({
      background: { kind: "loop", file: join(folder, "absent.mp4") },
    });
    const { signal } = new AbortController();

    await expect(
      renderer.render(clip, join(folder, "a.mp4"), signal),
    ).rejects.toMatchObject({ isClipAtFault: true });
    await expect(
      createClipRenderer({
        ffmpegPath: join(folder, "no-ffmpeg"),
        logger: silentLogger,
      }).render(clip, join(folder, "b.mp4"), signal),
    ).rejects.toMatchObject({ isClipAtFault: false });
  }, 60_000);
});
