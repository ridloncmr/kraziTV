// Proof that a generated clip comes out as described: its length, words, color, and sound.
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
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
import { brightBoxes, makeLogo } from "./aired-bug.js";
import { decodeCapture } from "./captured-frames.js";
import { loudnessLufs, soundSpans } from "./captured-sound.js";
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
/** Finds every pixel that is not dark, however thin, unlike `cropdetect`. */
const ANY_LIGHT = "bbox=min_val=60";
const NO_BOX = { left: NaN, right: NaN, top: NaN, bottom: NaN };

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

/** A media file's background, as the server describes one from its source facts. */
const mediaBackground = (
  file: string,
  frame: { width: number; height: number } | null,
): GeneratedClip["background"] => ({
  kind: "media",
  file,
  durationMs: 2_000,
  frame,
});

/** Makes a two-second red file in the matrix its size is read in, with no tag. */
const makeRed = (name: string, size: string, matrix: string): string => {
  const path = join(folder, `${name}.mkv`);
  makeTonedClip(
    path,
    `color=c=red:s=${size}:r=30`,
    { seconds: 2 },
    "-vf",
    `format=gbrp,scale=out_color_matrix=${matrix},format=yuv420p,setparams=colorspace=unknown`,
  );
  return path;
};

const expectRed = (file: string, part?: string): void => {
  const { mean, tag } = colorOf(file, part);
  expect(tag).toBe("bt709");
  RED.forEach((expected, plane) =>
    expect(
      Math.abs((mean[plane] ?? NaN) - expected),
      `${file}: ${mean.join(" ")}`,
    ).toBeLessThan(4),
  );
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
      background: {
        kind: "media",
        file: source,
        durationMs: 2_000,
        frame: { width: 640, height: 480 },
      },
      lengthMs: 5_000,
    });

    const { frames, analysis } = decodeCapture(bytes);
    expect(frames).toHaveLength(150);
    // The file's own tone is never heard.
    expect(analysis).toMatch(/silence_start: 0/);
    expect(soundSpans(bytes, "FL")).toEqual([]);
  }, 60_000);

  it.each(BUILT_IN_MUSIC)(
    "plays $name at the typical loudness, whatever part of it a clip holds",
    async ({ file: musicFile }) => {
      for (const lengthMs of [3_000, 15_000]) {
        const { bytes } = await render({ musicFile, lengthMs });

        expect(Math.abs(loudnessLufs(bytes) + 24)).toBeLessThan(1);
      }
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
    ["very wide signs", "‰".repeat(60)],
    ["the widest sign there is", "﷽".repeat(20)],
    ["a line break and a control character", "one\r\ntwo\u0007three"],
  ])(
    "keeps %s inside the frame",
    async (_label, words) => {
      const { bytes } = await render({
        background: { kind: "color", color: "black" },
        name: words,
        lines: [words, words],
        lengthMs: 3_000,
      });
      const box = brightBoxes(bytes, ANY_LIGHT).at(-1);
      const { left, right, top, bottom } = box ?? NO_BOX;

      expect(left).toBeGreaterThan(20);
      expect(right).toBeLessThan(1_900);
      expect(top).toBeGreaterThan(100);
      expect(bottom).toBeLessThan(980);
      // Centered, but for what a letter's own edges take.
      expect(Math.abs(left + right - 1_920)).toBeLessThan(60);
    },
    60_000,
  );

  it("keeps a red background red, whatever matrix its file is in", async () => {
    const hd = makeRed("red-hd", "1280x720", "bt709");
    const sd = makeRed("red-sd", "640x480", "smpte170m");
    const backgrounds: GeneratedClip["background"][] = [
      { kind: "color", color: "#ff0000" },
      mediaBackground(hd, { width: 1_280, height: 720 }),
      mediaBackground(hd, null),
      mediaBackground(sd, { width: 640, height: 480 }),
    ];
    for (const background of backgrounds) {
      const { file } = await render({
        ...NO_WORDS,
        background,
        lengthMs: 3_000,
      });
      expectRed(file);
    }
  }, 120_000);

  it("draws a red logo red over every kind of background, from a folder named like a number", async () => {
    const logoFolder = join(folder, "100%d");
    await mkdir(logoFolder);
    const logoFile = join(logoFolder, "it's, a [logo].png");
    makeLogo(logoFile, { color: "red" });
    const green = (name: string, size: string): string => {
      const path = join(folder, `${name}.mkv`);
      makeTonedClip(path, `color=c=green:s=${size}:r=30`, { seconds: 2 });
      return path;
    };
    const backgrounds: GeneratedClip["background"][] = [
      { kind: "static" },
      { kind: "color", color: "#1a2b3c" },
      mediaBackground(green("hd", "1280x720"), { width: 1_280, height: 720 }),
      mediaBackground(green("sd", "640x480"), { width: 640, height: 480 }),
    ];
    for (const background of backgrounds) {
      const { file } = await render({
        background,
        logoFile,
        lines: [],
        lengthMs: 3_000,
      });
      expectRed(file, "64:64:928:508");
    }
  }, 120_000);

  it.each([
    ["4096x1", { width: 960, height: 2 }],
    ["1x4096", { width: 2, height: 324 }],
  ])(
    "draws a logo of %s in the middle",
    async (size, expected) => {
      const logoFile = join(folder, `logo-${size}.png`);
      makeLogo(logoFile, { color: "white", size });
      const { bytes } = await render({
        background: { kind: "color", color: "black" },
        logoFile,
        lines: [],
        lengthMs: 3_000,
      });
      const { left, right, top, bottom } =
        brightBoxes(bytes, ANY_LIGHT).at(-1) ?? NO_BOX;

      // Compression blurs an edge.
      expect(Math.abs(right - left - expected.width)).toBeLessThan(9);
      expect(Math.abs(bottom - top - expected.height)).toBeLessThan(9);
      expect(Math.abs(left + right - 1_920)).toBeLessThan(9);
      expect(Math.abs(top + bottom - 1_080)).toBeLessThan(9);
    },
    60_000,
  );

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

  it("refuses a file with no picture left in it, soon and as the clip's own fault", async () => {
    const whole = join(folder, "whole.mp4");
    makeTonedClip(whole, "testsrc2=s=1280x720:r=24", { seconds: 60 });
    const bytes = await readFile(whole);
    // As an unfinished download leaves it: its index is whole, its pictures zeros.
    bytes.fill(0, bytes.indexOf("mdat") + 4, bytes.lastIndexOf("moov") - 4);
    const file = join(folder, "zeroed.mp4");
    await writeFile(file, bytes);
    const startedAt = performance.now();

    await expect(
      render({
        background: {
          kind: "media",
          file,
          durationMs: 60_000,
          frame: { width: 1_280, height: 720 },
        },
        lengthMs: 3_000,
      }),
    ).rejects.toMatchObject({ isClipAtFault: true });
    expect(performance.now() - startedAt).toBeLessThan(30_000);
  }, 60_000);

  it("refuses badly damaged music, which decodes to a blast", async () => {
    const musicFile = join(folder, "damaged.mp3");
    runFfmpeg(
      [
        ...["-f", "lavfi", "-i", "anoisesrc=d=20:c=pink:a=0.3:seed=1"],
        ...["-c:a", "libmp3lame", "-b:a", "128k", musicFile],
      ],
      "FFmpeg could not make the music",
    );
    const bytes = await readFile(musicFile);
    // One byte in a hundred, past the file's own header, alike in every run.
    for (let at = 2_000, step = 7; at < bytes.length; at += 50 + step) {
      step = (step * 37 + 11) % 101;
      bytes[at] = (bytes[at] ?? 0) ^ 0x5a;
    }
    await writeFile(musicFile, bytes);

    await expect(render({ musicFile, lengthMs: 15_000 })).rejects.toMatchObject(
      {
        isClipAtFault: true,
        message:
          "The music file is damaged: it decodes to sound far past full scale",
      },
    );
  }, 60_000);

  it("never blames the clip for a drive that is full or a folder it may not write", async () => {
    // Fails a write past the limit, as a full drive does.
    const full = join(folder, "full-drive-ffmpeg");
    await writeFile(
      full,
      `#!/bin/sh\ntrap '' XFSZ\nulimit -f 200\nexec "${ffmpegPath}" "$@"\n`,
      { mode: 0o755 },
    );
    const locked = join(folder, "locked");
    await mkdir(locked);
    await chmod(locked, 0o555);
    const { signal } = new AbortController();
    const clip = generatedClip({
      background: { kind: "static" },
      lengthMs: 3_000,
    });
    const onFullDrive = createClipRenderer({
      ffmpegPath: full,
      fontFile,
      logger: silentLogger,
    });

    for (const [drive, file] of [
      [onFullDrive, join(folder, "full.mp4")],
      [renderer, join(locked, "clip.mp4")],
      [renderer, join(folder, "absent", "clip.mp4")],
    ] as const) {
      await expect(
        drive.render(clip, file, signal),
        file,
      ).rejects.toMatchObject({
        name: "ClipRenderError",
        isClipAtFault: false,
      });
    }
    expect(await readdir(locked)).toEqual([]);
    expect(await readdir(folder)).not.toContain("full.mp4.partial");
  }, 120_000);

  it("never blames the clip when FFmpeg is told to stop from outside", async () => {
    const stopped = join(folder, "stopped");
    const rendering = renderer.render(
      generatedClip({ background: { kind: "static" }, lengthMs: 15_000 }),
      `${stopped}.mp4`,
      new AbortController().signal,
    );
    rendering.catch(() => {});
    await wait(1_000);
    const [pid] = childrenMatching(stopped);
    process.kill(pid ?? NaN, "SIGTERM");

    await expect(rendering).rejects.toMatchObject({ isClipAtFault: false });
  }, 60_000);
});
