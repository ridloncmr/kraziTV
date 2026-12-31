// Opt-in check that the station bug is drawn before frames reach the graphics chip.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";

import type { CurrentEncoder } from "../../src/video-encoder/contracts.js";
import { listRenderNodes } from "../../src/video-encoder/render-nodes.js";
import {
  expectBugAcrossSplices,
  expectBugThroughSizeChange,
  expectNoOutline,
} from "../aired-bug.js";

let directory: string;
let encoder: CurrentEncoder;

beforeAll(async () => {
  const [device] = await listRenderNodes();
  expect(device, "test:vaapi needs a render node").toBeDefined();
  encoder = {
    hardware: { name: "h264_vaapi", device: device ?? "" },
    maxCeiling: 1080,
  };
  directory = await mkdtemp(join(tmpdir(), "krazitv-vaapi-bug-"));
});

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps the bug its relative size at 480p and 1080p, through a black tail, and across splices to a card and back", async () => {
  await expectBugAcrossSplices(directory, encoder);
}, 60_000);

it("keeps the bug when a recording changes size and pixel format partway", async () => {
  await expectBugThroughSizeChange(directory, encoder);
}, 60_000);

it("draws no outline around a logo with a clear background", async () => {
  await expectNoOutline(directory, encoder);
}, 30_000);
