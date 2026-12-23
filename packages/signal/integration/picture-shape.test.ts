import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SourceFacts } from "../src/playout/contracts.js";
import { packageClip, runFfmpeg, videoFacts } from "./real-ffmpeg.js";

let directory: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  directory = await mkdtemp(join(tmpdir(), "krazitv-picture-shape-"));
});

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

/** Makes a second of plain gray, so any black in the result is a bar. */
function makeGrayClip(
  name: string,
  size: string,
  ...options: string[]
): string {
  const path = join(directory, name);
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i", `color=c=gray:s=${size}:r=30:d=1`],
      ...options,
      ...["-c:v", "libx264", "-pix_fmt", "yuv420p", path],
    ],
    "FFmpeg could not generate the picture-shape fixture",
  );
  return path;
}

/**
 * Packages a clip from its facts and answers the frame aired and the part of
 * it that is picture, as FFmpeg's crop detector writes it: `w:h:x:y`.
 */
function airedPicture(
  mediaPath: string,
  sourceFacts: SourceFacts,
): { canvas: string | undefined; picture: string | undefined } {
  const aired = packageClip(mediaPath, sourceFacts);
  const analysis = runFfmpeg(
    ["-i", aired, "-vf", "cropdetect=round=2:skip=0", "-f", "null", "-"],
    "FFmpeg could not decode the packaged picture",
  );
  return {
    canvas: /Video: h264[^\n]*?(\d{2,}x\d+)/.exec(analysis)?.[1],
    picture: [...analysis.matchAll(/crop=([\d:]+)/g)].at(-1)?.[1],
  };
}

describe("real FFmpeg picture shape", () => {
  it("fills the canvas of a widescreen DVD, whose pixels are not square", () => {
    const clip = makeGrayClip("dvd.mkv", "720x480", "-vf", "setsar=32/27");

    const { canvas, picture } = airedPicture(
      clip,
      videoFacts(720, 480, { sampleAspectRatio: { num: 32, den: 27 } }),
    );

    expect(canvas).toBe("854x480");
    // The display size is 853.33, so rounding may leave one dark column.
    expect(["854:480:0:0", "852:480:0:0"]).toContain(picture);
  }, 45_000);

  it("airs a rotate-flagged phone video upright between bars", () => {
    const stored = makeGrayClip("stored.mp4", "640x360");
    const clip = join(directory, "phone.mp4");
    runFfmpeg(
      ["-y", "-display_rotation", "90", "-i", stored, "-c", "copy", clip],
      "FFmpeg could not flag the picture-shape fixture as rotated",
    );

    // Source facts give the stored frame and say nothing about the flag.
    const { canvas, picture } = airedPicture(clip, videoFacts(640, 360));

    expect(canvas).toBe("640x360");
    // 360x640 turned upright, scaled to 360 lines: 202.5 columns.
    expect(picture).toMatch(/^20[024]:360:2(18|20):0$/);
  }, 45_000);
});
