import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_BROADCAST_PROFILE } from "../src/index.js";
import { packageClip, runFfmpeg, videoFacts } from "./real-ffmpeg.js";

/** A 4:3 DVD whose header says its frames hold two moments each. */
const INTERLACED_DVD = videoFacts(720, 480, {
  sampleAspectRatio: { num: 8, den: 9 },
  fieldOrder: "interlaced",
  frameRate: { num: 30_000, den: 1_001 },
});

let fixtureDirectory: string;
let clipPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-deinterlace-"));
  clipPath = join(fixtureDirectory, "interlaced.mkv");
  // Each frame weaves two moments of a moving picture, as a broadcast
  // camera records them, so its edges comb. The fractal looks natural enough
  // for `idet` to judge; it calls even a progressive test pattern combed.
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i", "mandelbrot=s=720x480:r=60000/1001"],
      ...["-t", "1", "-vf", "tinterlace=interleave_top,setsar=8/9"],
      ...["-pix_fmt", "yuv420p"],
      ...["-c:v", "libx264", "-flags", "+ilme+ildct", clipPath],
    ],
    "FFmpeg could not generate the interlaced fixture",
  );
});

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

/** Counts frames that comb and frames that do not, by looking at the picture. */
function countCombing(path: string): { combed: number; clean: number } {
  const report = runFfmpeg(
    ["-i", path, "-vf", "idet", "-f", "null", "-"],
    "FFmpeg could not look for combing",
  );
  // FFmpeg may set the filter up twice and print zeros for the unused one, so
  // only the last line counts the clip.
  const counts = [
    ...report.matchAll(
      /Single frame detection: TFF: *(\d+) BFF: *(\d+) Progressive: *(\d+)/g,
    ),
  ].at(-1);
  expect(counts, report).toBeDefined();
  return {
    combed: Number(counts?.[1]) + Number(counts?.[2]),
    clean: Number(counts?.[3]),
  };
}

describe("real FFmpeg deinterlacing", () => {
  it("removes an interlaced item's combing, and leaves it when the owner says so", () => {
    const fixed = countCombing(
      packageClip(clipPath, { sourceFacts: INTERLACED_DVD }),
    );
    const untouched = countCombing(
      packageClip(
        clipPath,
        { sourceFacts: INTERLACED_DVD },
        {
          ...DEFAULT_BROADCAST_PROFILE,
          deinterlace: "never",
        },
      ),
    );

    // `idet` misjudges the clip's first frame, which has none before it to
    // compare with. Thirty come out for thirty in, so motion keeps its rate.
    expect(fixed).toEqual({ combed: 1, clean: 29 });
    // The clip really combs, so the first result is the filter's doing.
    expect(untouched).toEqual({ combed: 30, clean: 0 });
  }, 45_000);
});
