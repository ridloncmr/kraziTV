// Opt-in check that a TV recording airs from the right picture however far apart its keyframes are.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, it } from "vitest";

import { expectRecordingInPlace } from "./aired-recording.js";
import { runFfmpeg } from "./real-ffmpeg.js";

let directory: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  directory = await mkdtemp(join(tmpdir(), "krazitv-far-keyframes-"));
});

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("a recording tuned into, back from a break, or crashed on the air", () => {
  it.each([
    { codec: "h264", everyS: 1 },
    { codec: "h264", everyS: 8 },
    { codec: "h264", everyS: 20 },
    { codec: "hevc", everyS: 1 },
    { codec: "hevc", everyS: 8 },
    { codec: "hevc", everyS: 20 },
  ] as const)(
    "airs from the right picture in $codec with a keyframe every $everyS s",
    async (recording) => {
      await expectRecordingInPlace(directory, recording);
    },
    90_000,
  );

  it("airs from the right picture in software after the graphics chip failed", async () => {
    await expectRecordingInPlace(directory, {
      codec: "h264",
      everyS: 8,
      encoder: {
        hardware: { name: "h264_vaapi", device: "/dev/dri/none" },
        maxCeiling: 1080,
      },
      airings: ["tune", "break"],
    });
  }, 90_000);
});
