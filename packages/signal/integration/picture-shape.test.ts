import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_BROADCAST_PROFILE } from "../src/index.js";
import { buildFfmpegArguments } from "../src/ffmpeg/packaging/arguments/ffmpeg-arguments.js";
import { planPackaging } from "../src/krazi-morph/plan-packaging.js";
import type { SourceFacts, SourceHints } from "../src/playout/contracts.js";
import { programSignalItem } from "../src/testing/program-signal-item.js";
import { runFfmpeg } from "./real-ffmpeg.js";

type VideoFacts = NonNullable<SourceFacts["video"]>;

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
  facts: Partial<VideoFacts>,
  shape: SourceHints["shape"] = null,
): { canvas: string | undefined; picture: string | undefined } {
  const item = programSignalItem({
    mediaPath,
    hasAudio: false,
    sourceFacts: {
      video: {
        codec: "h264",
        width: 0,
        height: 0,
        sampleAspectRatio: { num: 1, den: 1 },
        fieldOrder: "progressive",
        fieldOrderSource: "header",
        frameRate: { num: 30, den: 1 },
        ...facts,
      },
      audio: null,
    },
    sourceHints: { interlaced: null, shape, playSafe: false },
  });
  const args = buildFfmpegArguments(
    item,
    planPackaging(item, {
      profile: DEFAULT_BROADCAST_PROFILE,
      startsSession: false,
      previous: undefined,
    }),
  );
  const aired = `${mediaPath}.ts`;
  runFfmpeg(
    ["-y", ...args.slice(0, -1), aired],
    "FFmpeg could not package the picture-shape fixture",
  );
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

    const { canvas, picture } = airedPicture(clip, {
      width: 720,
      height: 480,
      sampleAspectRatio: { num: 32, den: 27 },
    });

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
    const { canvas, picture } = airedPicture(clip, { width: 640, height: 360 });

    expect(canvas).toBe("640x360");
    // 360x640 turned upright, scaled to 360 lines: 202.5 columns.
    expect(picture).toMatch(/^20[024]:360:2(18|20):0$/);
  }, 45_000);

  it.each([
    {
      hint: "4:3",
      frame: {
        width: 1280,
        height: 720,
        sampleAspectRatio: { num: 1, den: 1 },
      },
      picture: "960x720",
      aired: "960x720",
    },
    {
      hint: "16:9",
      frame: { width: 640, height: 480, sampleAspectRatio: { num: 1, den: 1 } },
      picture: "640x360",
      aired: "640x360",
    },
    {
      // 4:3 inside a widescreen DVD's frame, whose pixels are not square.
      hint: "4:3",
      frame: {
        width: 720,
        height: 480,
        sampleAspectRatio: { num: 32, den: 27 },
      },
      picture: "540x480",
      aired: "640x480",
    },
    {
      // 16:9 letterboxed in a 4:3 PAL DVD's frame, also not square.
      hint: "16:9",
      frame: {
        width: 720,
        height: 576,
        sampleAspectRatio: { num: 16, den: 15 },
      },
      picture: "720x432",
      aired: "768x432",
    },
  ] as const)(
    "crops a $picture picture out of its baked-in bars when hinted $hint",
    ({ hint, frame, picture, aired }) => {
      const { num, den } = frame.sampleAspectRatio;
      const clip = makeGrayClip(
        `bars-${picture}.mkv`,
        picture,
        "-vf",
        `pad=${frame.width}:${frame.height}:(ow-iw)/2:(oh-ih)/2,setsar=${num}/${den}`,
      );
      const whole = `${aired.replace("x", ":")}:0:0`;

      expect(airedPicture(clip, frame).picture).not.toBe(whole);
      expect(airedPicture(clip, frame, hint)).toEqual({
        canvas: aired,
        picture: whole,
      });
    },
    45_000,
  );

  it("still airs a hinted video that FFmpeg turns upright, narrower than its crop", () => {
    const stored = makeGrayClip("hinted-stored.mp4", "640x360");
    const clip = join(directory, "hinted-phone.mp4");
    runFfmpeg(
      ["-y", "-display_rotation", "90", "-i", stored, "-c", "copy", clip],
      "FFmpeg could not flag the picture-shape fixture as rotated",
    );

    // The 480x360 crop takes the 360x360 there is, unstretched.
    expect(airedPicture(clip, { width: 640, height: 360 }, "4:3")).toEqual({
      canvas: "480x360",
      picture: "360:360:60:0",
    });
  }, 45_000);
});
