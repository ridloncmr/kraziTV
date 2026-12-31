// Opt-in check that the station bug is drawn where it belongs and leaves the show alone.
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_BROADCAST_PROFILE } from "../src/index.js";
import type { StationBug } from "../src/krazi-morph/contracts.js";
import { planPackaging } from "../src/krazi-morph/plan-packaging.js";
import { buildFfmpegArguments } from "../src/ffmpeg/packaging/arguments/ffmpeg-arguments.js";
import { programSignalItem } from "../src/testing/program-signal-item.js";
import { SOFTWARE_ENCODER } from "../src/video-encoder/contracts.js";
import {
  airWhileLogoChanges,
  brightBoxes,
  expectBugAcrossSplices,
  expectBugThroughSizeChange,
  expectNoOutline,
  largeBug,
  makeLogo,
} from "./aired-bug.js";
import { packageClip, runFfmpeg, videoFacts } from "./real-ffmpeg.js";

type Size = readonly [width: number, height: number];
const HD: Size = [1_920, 1_080];
const SD: Size = [640, 480];

let directory: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  directory = await mkdtemp(join(tmpdir(), "krazitv-station-bug-"));
});

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

/** Makes a one-second silent file of a generated picture. */
function makeClip(
  name: string,
  picture: string,
  ...encoding: string[]
): string {
  const path = join(directory, `${name}.mkv`);
  runFfmpeg(
    ["-y", "-f", "lavfi", "-i", `${picture}:r=30:d=1`, ...encoding, path],
    `FFmpeg could not generate ${name}`,
  );
  return path;
}

it("keeps the bug the same relative size at 480p and 1080p, through a black tail, and across splices to a card and back", async () => {
  await expectBugAcrossSplices(directory);
}, 60_000);

it("keeps the bug when a file changes size and pixel format partway", async () => {
  await expectBugThroughSizeChange(directory);
}, 60_000);

it("draws no outline around a logo with a clear background", async () => {
  await expectNoOutline(directory);
}, 30_000);

describe("a logo that changes on disk while its program airs", () => {
  // FFmpeg opens the logo again when the picture changes size, four seconds in.
  it.each([
    { partSeconds: 4, airtimeMs: 9_000, what: "a change after 4 s" },
    // FFmpeg finds no keyframe for eight seconds after this one (ADR 0020).
    { partSeconds: 10, airtimeMs: 18_000, what: "keyframes 8 s apart" },
  ])(
    "costs the program only its bug when it is removed, with $what",
    async (recording) => {
      const { warnings, boxes } = await airWhileLogoChanges(
        directory,
        (path) => rm(path),
        recording,
      );

      expect(warnings).toEqual([
        "signal_item_replaced_by_stand_in",
        "signal_item_restarted",
        "station_logo_missing",
      ]);
      // The bug, then the offline card, then black programs with nothing on them,
      // whose frames `cropdetect` gives no real box.
      const cardAt = boxes.findIndex(({ top }) => top > 100);
      const backAt = boxes.findIndex(
        ({ left, right }, index) => index > cardAt && right <= left,
      );
      expect(cardAt).toBeGreaterThan(3 * 30);
      expect(backAt).toBeGreaterThan(cardAt);
      expect(backAt - cardAt).toBeLessThan(75);
    },
    60_000,
  );

  it("is drawn anew when it is replaced", async () => {
    const { warnings, boxes } = await airWhileLogoChanges(
      directory,
      async (path) => {
        const next = `${path}.next.png`;
        makeLogo(next, { color: "white", size: "512x512" });
        await rename(next, path);
      },
    );

    expect(warnings).toEqual([]);
    // Twice as wide as it is tall, then square.
    const widths = new Set(boxes.map(({ left, right }) => right - left));
    expect([...widths]).toEqual([172, 86]);
  }, 30_000);
});

describe("a logo", () => {
  it.each([
    ["in a folder named like a numbered sequence", "100%d", "1024x512"],
    ["4096 pixels wide and 1 tall", "wide", "4096x1"],
    ["1 pixel wide and 4096 tall", "tall", "1x4096"],
  ])(
    "%s is drawn in its corner",
    async (_label, folder, size) => {
      await mkdir(join(directory, folder));
      const logoPath = join(directory, folder, "logo.png");
      makeLogo(logoPath, { color: "white", size });
      const aired = packageClip(makeClip(folder, "color=c=black:s=640x480"), {
        sourceFacts: videoFacts(...SD),
        stationBug: largeBug(logoPath, { opacity: 1 }),
      });

      const boxes = brightBoxes(await readFile(aired), "bbox=min_val=60");
      expect(boxes.length).toBeGreaterThan(25);
      for (const { left, top, bottom } of boxes) {
        expect(left).toBeGreaterThan(440);
        expect(top).toBeLessThan(24);
        expect(bottom).toBeLessThan(82);
      }
    },
    30_000,
  );

  it.each([
    ["a 480p", SD, "smpte170m"],
    ["a 1080p", HD, "bt709"],
  ] as const)(
    "that is red is seen as red on %s picture",
    (name, [width, height], matrix) => {
      const logoPath = join(directory, "red.png");
      makeLogo(logoPath, { color: "red" });
      const aired = packageClip(
        makeClip(name, `color=c=gray:s=${width}x${height}`),
        {
          sourceFacts: videoFacts(width, height),
          stationBug: largeBug(logoPath, { opacity: 1 }),
        },
      );

      // The middle of the logo, read as a player reads a file of this size.
      const report = runFfmpeg(
        [
          ...["-i", aired, "-vf"],
          `crop=16:16:iw-ih*0.16-8:ih*0.1-8,scale=in_color_matrix=${matrix},format=gbrp,showinfo`,
          ...["-f", "null", "-"],
        ],
        "FFmpeg could not read the logo's color",
      );
      const [, green, blue, red] =
        /mean:\[(\d+) (\d+) (\d+)/.exec(report)?.map(Number) ?? [];
      expect(red, report).toBeGreaterThan(245);
      expect(green, report).toBeLessThan(10);
      expect(blue, report).toBeLessThan(10);
    },
    30_000,
  );
});

/**
 * Packages a one-second file as it would air but losslessly, because the
 * encoder's rounding would hide a change, or make one.
 */
function packageLosslessly(
  mediaPath: string,
  size: Size,
  stationBug?: StationBug,
): string {
  const item = programSignalItem({
    mediaPath,
    hasAudio: false,
    sourceFacts: videoFacts(...size),
    ...(stationBug && { stationBug }),
  });
  const plan = planPackaging(item, {
    profile: DEFAULT_BROADCAST_PROFILE,
    encoder: SOFTWARE_ENCODER,
    startsSession: false,
    previous: undefined,
  });
  const args = [...buildFfmpegArguments(item, plan).slice(0, -1)];
  args.splice(args.indexOf("-crf"), 2, "-qp", "0");
  const aired = `${mediaPath}.${stationBug ? "bug" : "plain"}.ts`;
  runFfmpeg(["-y", ...args, aired], `FFmpeg could not package ${mediaPath}`);
  return aired;
}

/** A checksum of every decoded frame, blacked out first where the filter says. */
async function frameChecksums(path: string, filter: string): Promise<string[]> {
  const list = `${path}.md5`;
  runFfmpeg(
    ["-y", "-i", path, "-vf", filter, "-f", "framemd5", list],
    `FFmpeg could not read ${path}`,
  );
  const lines = (await readFile(list, "utf8")).split("\n");
  return lines
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split(",").at(-1)?.trim() ?? "");
}

/** The pixel format and color tags FFmpeg reports for a file, such as `yuv420p(tv, bt709)`. */
function colorTags(path: string): string | undefined {
  const report = runFfmpeg(
    ["-i", path, "-frames:v", "1", "-f", "null", "-"],
    `FFmpeg could not read ${path}`,
  );
  return /Video: h264[^\n]*?, (\w+(?:\([^)]*\))?), \d+x\d+/.exec(report)?.[1];
}

/** Encodes a file whose header says how its color is stored, or that it is not said. */
const h264Tagged = (code: number): string[] => [
  ...["-pix_fmt", "yuv420p", "-c:v", "libx264", "-bsf:v"],
  `h264_metadata=colour_primaries=${code}:transfer_characteristics=${code}:matrix_coefficients=${code}`,
];
const ffv1 = (pixelFormat: string): string[] => [
  ...["-c:v", "ffv1", "-pix_fmt", pixelFormat],
];
const [BT_709, UNTAGGED, BT_601] = [1, 2, 6];

it.each([
  ["an untagged HD show", HD, h264Tagged(UNTAGGED)],
  ["an HD show tagged BT.709", HD, h264Tagged(BT_709)],
  ["an untagged SD show", SD, h264Tagged(UNTAGGED)],
  ["an SD show tagged BT.601", SD, h264Tagged(BT_601)],
  ["an SD show tagged BT.709", SD, h264Tagged(BT_709)],
  // These have no matrix of their own, so FFmpeg 7.1 would take the logo's.
  ["an RGB HD show", HD, ffv1("gbrp")],
  ["an RGB SD show", SD, ffv1("bgr0")],
  ["a gray SD show", SD, ffv1("gray")],
] as const)(
  "changes nothing of %s but the logo's own corner",
  async (name, size, encoding) => {
    const [width, height] = size;
    const logoPath = join(directory, "red.png");
    makeLogo(logoPath, { color: "red" });
    const clip = makeClip(name, `testsrc2=s=${width}x${height}`, ...encoding);
    const plain = packageLosslessly(clip, size);
    const drawn = packageLosslessly(clip, size, largeBug(logoPath));

    // Covers a 2:1 logo with its margin, to an even pixel past its edges.
    const [coverWidth, coverHeight] = [0.3, 0.18].map(
      (share) => 2 * Math.round((height * share) / 2),
    );
    const cover = `drawbox=x=iw-${coverWidth}:y=0:w=${coverWidth}:h=${coverHeight}:color=black:t=fill`;
    const [plainShow, drawnShow] = [
      await frameChecksums(plain, cover),
      await frameChecksums(drawn, cover),
    ];
    expect(plainShow.length).toBeGreaterThan(25);
    expect(drawnShow).toEqual(plainShow);
    expect(colorTags(plain)).toBeDefined();
    expect(colorTags(drawn)).toBe(colorTags(plain));
    // The logo really is under the cover.
    expect(await frameChecksums(drawn, "null")).not.toEqual(
      await frameChecksums(plain, "null"),
    );
  },
  60_000,
);
