// Opt-in check that a recording encoded on the graphics chip airs from the right picture too.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";

import type { CurrentEncoder } from "../../src/video-encoder/contracts.js";
import { listRenderNodes } from "../../src/video-encoder/render-nodes.js";
import { expectRecordingInPlace } from "../aired-recording.js";

let directory: string;
let encoder: CurrentEncoder;

beforeAll(async () => {
  const [device] = await listRenderNodes();
  expect(device, "test:vaapi needs a render node").toBeDefined();
  encoder = {
    hardware: { name: "h264_vaapi", device: device ?? "" },
    maxCeiling: 1080,
  };
  directory = await mkdtemp(join(tmpdir(), "krazitv-vaapi-keyframes-"));
});

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  { codec: "h264", everyS: 8 },
  { codec: "h264", everyS: 20 },
  { codec: "hevc", everyS: 8 },
] as const)(
  "airs a recording in $codec with a keyframe every $everyS s from the right picture",
  async (recording) => {
    await expectRecordingInPlace(directory, { ...recording, encoder });
  },
  90_000,
);
