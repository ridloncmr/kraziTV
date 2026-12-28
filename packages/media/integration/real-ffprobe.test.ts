import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMediaProber } from "../src/index.js";
import { checkPngLogo } from "../src/logo/check-png-logo.js";
import { renderSvgLogo } from "../src/logo/render-svg-logo.js";
import {
  compressedZeros,
  pngChunk,
  pngWithChunks,
} from "../src/testing/png-chunks.js";

const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";
const ffprobePath = process.env.FFPROBE_PATH || "ffprobe";

let fixtureDirectory: string;
let toneMediaPath: string;
let silentMediaPath: string;
let coverArtMediaPath: string;
let anamorphicMediaPath: string;
let interlacedMediaPath: string;
let progressiveMediaPath: string;
let twoPictureMediaPath: string;
let chapteredMediaPath: string;

beforeAll(async () => {
  requireExecutable("ffmpeg", ffmpegPath, "FFMPEG_PATH");
  requireExecutable("ffprobe", ffprobePath, "FFPROBE_PATH");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-ffprobe-"));

  // MOV keeps each stream's native timescale, so ffprobe reports exact sample
  // and frame counts: 120024 PCM samples at 48 kHz outlast the 2 s video and
  // make the format duration exactly 2.500500 s. Both sources are bounded at
  // the input because an output frame limit would also cut the audio short.
  toneMediaPath = join(fixtureDirectory, "color-and-tone.mov");
  generateMediaFile([
    ...["-f", "lavfi", "-i", "color=c=blue:s=64x64:r=25:d=2"],
    ...[
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000:duration=2.5005",
    ],
    ...["-map", "0:v:0", "-map", "1:a:0"],
    ...["-c:v", "mpeg4", "-c:a", "pcm_s16le", toneMediaPath],
  ]);

  // 75 frames at 30000/1001 fps last exactly 75075/30000 = 2.502500 s.
  silentMediaPath = join(fixtureDirectory, "color-only.mov");
  generateMediaFile([
    ...["-f", "lavfi", "-i", "color=c=red:s=64x64:r=30000/1001"],
    ...["-frames:v", "75", "-c:v", "mpeg4", silentMediaPath],
  ]);

  // An audio file whose only picture is one frame of cover art. MP4 marks it
  // with the attached_pic disposition; Matroska would store an attachment.
  coverArtMediaPath = join(fixtureDirectory, "tone-with-cover.mp4");
  generateMediaFile([
    ...["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2"],
    ...["-f", "lavfi", "-i", "color=c=red:s=64x64:r=25:d=0.04"],
    ...["-map", "0:a:0", "-map", "1:v:0", "-c:a", "aac", "-c:v", "mjpeg"],
    ...["-disposition:v:0", "attached_pic", coverArtMediaPath],
  ]);

  // A widescreen DVD rip: 720x480 frames shown wider than they are stored, with
  // surround sound and two subtitle tracks.
  anamorphicMediaPath = join(fixtureDirectory, "anamorphic.mkv");
  const subtitlePath = join(fixtureDirectory, "subtitle.srt");
  await writeFile(subtitlePath, "1\n00:00:00,000 --> 00:00:01,000\nHello\n");
  generateMediaFile([
    ...["-f", "lavfi", "-i", "color=c=green:s=720x480:r=24000/1001:d=1"],
    ...["-f", "lavfi", "-i", "anullsrc=r=48000:cl=5.1:d=1"],
    ...["-i", subtitlePath],
    ...["-map", "0:v:0", "-map", "1:a:0", "-map", "2:s:0", "-map", "2:s:0"],
    ...["-vf", "setsar=32/27", "-c:v", "mpeg4", "-c:a", "aac", "-c:s", "srt"],
    ...["-metadata:s:s:0", "language=eng", "-disposition:s:0", "default"],
    ...["-metadata:s:s:1", "language=jpn", "-disposition:s:1", "forced"],
    anamorphicMediaPath,
  ]);

  // AVI has nowhere to say whether FFV1 frames are interlaced, so both files
  // have a silent header. The first weaves two moments into each frame. The
  // pattern is blurred because idet mistakes its hard edges for interlacing.
  interlacedMediaPath = join(fixtureDirectory, "interlaced.avi");
  progressiveMediaPath = join(fixtureDirectory, "progressive.avi");
  for (const [path, rate, filter] of [
    [interlacedMediaPath, "50", "tinterlace=interleave_top,setfield=prog"],
    [progressiveMediaPath, "25", "setfield=prog"],
  ]) {
    generateMediaFile([
      ...[
        "-f",
        "lavfi",
        "-i",
        `testsrc2=s=320x240:r=${rate},gblur=4`,
        "-t",
        "4",
      ],
      ...["-vf", filter, "-pix_fmt", "yuv420p", "-c:v", "ffv1", path],
    ]);
  }

  // The interlaced picture first, then a larger progressive one, which FFmpeg
  // would pick by itself because it prefers the largest frame.
  twoPictureMediaPath = join(fixtureDirectory, "two-pictures.avi");
  generateMediaFile([
    ...["-i", interlacedMediaPath],
    ...["-f", "lavfi", "-i", "testsrc2=s=640x480:r=25,gblur=4,setfield=prog"],
    ...["-t", "4", "-map", "0:v:0", "-map", "1:v:0"],
    ...["-pix_fmt", "yuv420p", "-c:v", "ffv1", "-c:v:0", "copy"],
    twoPictureMediaPath,
  ]);

  // One chapter off the whole second and one without a title.
  chapteredMediaPath = join(fixtureDirectory, "chaptered.mkv");
  const chaptersPath = join(fixtureDirectory, "chapters.ffmetadata");
  await writeFile(
    chaptersPath,
    [
      ";FFMETADATA1",
      ...["[CHAPTER]", "TIMEBASE=1/1000", "START=0", "END=1250"],
      "title=Cold Open",
      ...["[CHAPTER]", "TIMEBASE=1/1000", "START=1250", "END=3000"],
      "",
    ].join("\n"),
  );
  generateMediaFile([
    ...["-f", "lavfi", "-i", "color=c=blue:s=64x64:r=25:d=3"],
    ...["-f", "ffmetadata", "-i", chaptersPath],
    ...["-map", "0:v:0", "-map_chapters", "1", "-c:v", "mpeg4"],
    chapteredMediaPath,
  ]);
  // Several cold process launches can be slow while Windows Defender scans them.
}, 30_000);

afterAll(async () => {
  if (fixtureDirectory) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

// Leaves headroom above the prober's 10 s limit so a slow ffprobe reports timed_out.
const TEST_TIMEOUT_MS = 20_000;

describe(
  "createMediaProber against real ffprobe",
  { timeout: TEST_TIMEOUT_MS },
  () => {
    const prober = () =>
      createMediaProber({ ffprobePath, ffmpegPath, timeoutMs: 10_000 });

    it("rounds a half-millisecond duration up and detects audio", async () => {
      const { size, mtimeMs } = await stat(toneMediaPath);
      await expect(prober().probe(toneMediaPath)).resolves.toMatchObject({
        fileSize: size,
        fileModifiedAt: Math.trunc(mtimeMs),
        durationMs: 2_501,
        hasAudio: true,
        hasVideo: true,
      });
    });

    it("rounds a video-only duration and reports no audio", async () => {
      await expect(prober().probe(silentMediaPath)).resolves.toMatchObject({
        durationMs: 2_503,
        hasAudio: false,
        hasVideo: true,
        audio: null,
      });
    });

    it("reports no video for audio whose only picture is cover art", async () => {
      const result = await prober().probe(coverArtMediaPath);

      expect(result).toMatchObject({
        hasAudio: true,
        hasVideo: false,
        video: null,
      });
      // AAC framing can shift the container duration by a few milliseconds.
      expect(Math.abs(result.durationMs - 2_000)).toBeLessThan(50);
    });

    it("reads chapter marks", async () => {
      await expect(prober().probe(chapteredMediaPath)).resolves.toMatchObject({
        durationMs: 3_000,
        chapters: [
          { startMs: 0, title: "Cold Open" },
          { startMs: 1_250, title: null },
        ],
      });
    });

    it("leaves the probe of a file without chapters unchanged", async () => {
      const { size, mtimeMs } = await stat(silentMediaPath);
      await expect(prober().probe(silentMediaPath)).resolves.toEqual({
        durationMs: 2_503,
        hasAudio: false,
        hasVideo: true,
        video: {
          codec: "mpeg4",
          profile: "Simple Profile",
          level: 1,
          width: 64,
          height: 64,
          sampleAspectRatio: { num: 1, den: 1 },
          pixelFormat: "yuv420p",
          // The header is silent, and a flat color shows no fields either.
          fieldOrder: null,
          fieldOrderSource: null,
          frameRate: { num: 30_000, den: 1_001 },
        },
        audio: null,
        subtitleTracks: [],
        chapters: [],
        fileSize: size,
        fileModifiedAt: Math.trunc(mtimeMs),
      });
    });

    it("detects whether a picture is interlaced when its header is silent", async () => {
      await expect(prober().probe(interlacedMediaPath)).resolves.toMatchObject({
        video: { fieldOrder: "interlaced", fieldOrderSource: "detected" },
        fileSize: expect.any(Number),
      });
      await expect(prober().probe(progressiveMediaPath)).resolves.toMatchObject(
        {
          video: { fieldOrder: "progressive", fieldOrderSource: "detected" },
          fileSize: expect.any(Number),
        },
      );
    });

    it("judges the picture whose facts it stores when a file has two", async () => {
      await expect(prober().probe(twoPictureMediaPath)).resolves.toMatchObject({
        video: {
          width: 320,
          height: 240,
          fieldOrder: "interlaced",
          fieldOrderSource: "detected",
        },
      });
    });

    it("reads an anamorphic file's source facts and subtitle tracks", async () => {
      await expect(prober().probe(anamorphicMediaPath)).resolves.toMatchObject({
        video: {
          codec: "mpeg4",
          profile: "Simple Profile",
          level: 1,
          width: 720,
          height: 480,
          sampleAspectRatio: { num: 32, den: 27 },
          pixelFormat: "yuv420p",
          fieldOrder: "progressive",
          fieldOrderSource: "header",
          frameRate: { num: 24_000, den: 1_001 },
        },
        audio: {
          codec: "aac",
          channels: 6,
          sampleRate: 48_000,
          channelLayout: "5.1",
        },
        subtitleTracks: [
          {
            index: 0,
            codec: "subrip",
            language: "eng",
            forced: false,
            default: true,
          },
          {
            index: 1,
            codec: "subrip",
            language: "jpn",
            forced: true,
            default: false,
          },
        ],
      });
    });
  },
);

describe(
  "checkPngLogo against real ffprobe",
  { timeout: TEST_TIMEOUT_MS },
  () => {
    const check = (path: string) =>
      checkPngLogo(path, { ffprobePath, timeoutMs: 10_000 });

    // Writes a PNG of one color and size, or an animated one.
    function writePng(name: string, size: string, output: string[]): string {
      const path = join(fixtureDirectory, name);
      const source = `color=red:s=${size}:r=5:d=1,format=rgb24`;
      generateMediaFile(["-f", "lavfi", "-i", source, ...output, path]);
      return path;
    }

    it("accepts a still PNG up to the size limit, and one made from an SVG", async () => {
      // The deepest colors take the most memory a picture this size can.
      const largest = writePng("largest.png", "4096x4096", [
        ...["-frames:v", "1", "-pix_fmt", "rgba64be"],
      ]);
      await expect(check(largest)).resolves.toBeUndefined();

      const tiny = writePng("tiny.png", "1x1", ["-frames:v", "1"]);
      await expect(check(tiny)).resolves.toBeUndefined();

      const rendered = join(fixtureDirectory, "rendered.png");
      await writeFile(
        rendered,
        await renderSvgLogo(
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 1"><circle r="1"/></svg>',
          ),
        ),
      );
      await expect(check(rendered)).resolves.toBeUndefined();
    });

    it("refuses a PNG past the size limit, whether by side or by area", async () => {
      for (const size of ["4097x10", "6000x6000"]) {
        const path = writePng(`${size}.png`, size, ["-frames:v", "1"]);
        await expect(check(path)).rejects.toMatchObject({ code: "too_large" });
      }
    });

    it("refuses oversized text behind a broken first picture", async () => {
      // FFmpeg skips a picture with no pixels and opens the one after it.
      const text = Buffer.concat([
        Buffer.from("note\0\0"),
        await compressedZeros(20),
      ]);
      const broken = pngWithChunks().subarray(0, 33); // Signature and header.
      const end = pngChunk("IEND", Buffer.alloc(0));
      const path = join(fixtureDirectory, "joined.png");
      await writeFile(
        path,
        Buffer.concat([broken, end, pngWithChunks(pngChunk("zTXt", text))]),
      );
      await expect(check(path)).rejects.toMatchObject({
        code: "oversized_data",
      });
    });

    it("accepts a PNG with as much besides its picture as is allowed", async () => {
      const profile = Buffer.concat([
        Buffer.from("name\0\0"),
        await compressedZeros(7),
      ]);
      const notes = Array.from({ length: 200 }, (_, index) =>
        pngChunk("tEXt", Buffer.from(`note${index}\0text`)),
      );
      const path = join(fixtureDirectory, "full.png");
      await writeFile(path, pngWithChunks(pngChunk("iCCP", profile), ...notes));
      await expect(check(path)).resolves.toBeUndefined();
    });

    it("refuses an animated PNG", async () => {
      const path = writePng("animated.png", "64x32", ["-f", "apng"]);
      await expect(check(path)).rejects.toMatchObject({ code: "animated" });
    });

    it("refuses a file that is not a PNG, whatever its name", async () => {
      const jpeg = writePng("jpeg.png", "64x32", [
        ...["-frames:v", "1", "-c:v", "mjpeg", "-f", "image2"],
      ]);
      const playlist = join(fixtureDirectory, "playlist.png");
      await writeFile(
        playlist,
        "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nhttp://127.0.0.1:9/a.ts\n",
      );
      const cutShort = join(fixtureDirectory, "cut-short.png");
      const whole = await readFile(
        writePng("whole.png", "64x32", ["-frames:v", "1"]),
      );
      await writeFile(cutShort, whole.subarray(0, 50));

      for (const path of [jpeg, playlist, cutShort]) {
        await expect(check(path)).rejects.toMatchObject({ code: "not_png" });
      }
    });
  },
);

/**
 * Fails loudly when a tool is missing: running this suite is the explicit
 * opt-in, so a silent skip would hide an unverified real-ffprobe gate.
 */
function requireExecutable(name: string, path: string, envName: string): void {
  const result = spawnSync(path, ["-version"], {
    shell: false,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      `${name} is required for test:ffprobe but "${path}" could not run. Install FFmpeg or set ${envName} to its executable.`,
      { cause: result.error },
    );
  }
}

/** Writes one controlled fixture with FFmpeg, surfacing its stderr on failure. */
function generateMediaFile(args: readonly string[]): void {
  const result = spawnSync(
    ffmpegPath,
    ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", ...args],
    { encoding: "utf8", shell: false, windowsHide: true },
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `FFmpeg could not generate a probe fixture: ${result.stderr?.trim() || result.error?.message}`,
      { cause: result.error },
    );
  }
}
