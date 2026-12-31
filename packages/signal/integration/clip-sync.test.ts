import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFfmpegSignalPackager, SystemRuntime } from "../src/index.js";
import { programSignalItem } from "../src/testing/program-signal-item.js";
import { airItems } from "./aired-items.js";
import {
  ffmpegPath,
  hasCatchUpRate,
  packageClip,
  runFfmpeg,
  silentLogger,
  videoFacts,
} from "./real-ffmpeg.js";

const AIRTIME_MS = 7_000;
const NTSC = { num: 30_000, den: 1_001 };
const FILM = { num: 24_000, den: 1_001 };
type FrameRate = typeof NTSC;

let directory: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  directory = await mkdtemp(join(tmpdir(), "krazitv-clip-sync-"));
});

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

/** Makes a clip that turns white and beeps on the same frame, every two seconds or so. */
function makeFlashingClip({ num, den }: FrameRate): string {
  const path = join(directory, `clip-${num}-${den}.mkv`);
  const periodFrames = 2 * Math.round(num / den);
  const litFrames = periodFrames / 4;
  const beep = `lt(mod(t\\,${periodFrames}*${den}/${num})\\,${litFrames}*${den}/${num})`;
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i", `color=c=black:s=320x240:r=${num}/${den}`],
      ...["-f", "lavfi", "-i", `aevalsrc=0.8*sin(2*PI*1000*t)*${beep}:s=48000`],
      "-vf",
      `drawbox=c=white:t=fill:enable='lt(mod(n,${periodFrames}),${litFrames})'`,
      ...["-t", `${AIRTIME_MS / 1_000 + 1}`],
      // Lossless, so only what packaging does can move the beep.
      ...["-c:v", "libx264", "-c:a", "pcm_s16le", path],
    ],
    "FFmpeg could not generate the flashing clip",
  );
  return path;
}

/** When each flash and each beep after the first begins, in seconds. */
function readFlashes(path: string): { flashes: number[]; beeps: number[] } {
  const report = runFfmpeg(
    [
      ...["-i", path, "-map", "0:v:0", "-map", "0:a:0", "-vf", "showinfo"],
      // Above what AAC spreads ahead of a sudden sound.
      ...["-af", "silencedetect=n=-20dB:d=0.3", "-f", "null", "-"],
    ],
    "FFmpeg could not decode the aired clip",
  );
  const frames = [...report.matchAll(/pts_time:([\d.]+).*? mean:\[(\d+)/g)].map(
    ([, atS, luma]) => ({ atS: Number(atS), isLit: Number(luma) > 125 }),
  );
  const flashes = frames.filter(
    ({ isLit }, index) => isLit && frames[index - 1]?.isLit === false,
  );
  return {
    flashes: flashes.map(({ atS }) => atS),
    beeps: [...report.matchAll(/silence_end: ([\d.]+)/g)].map(([, atS]) =>
      Number(atS),
    ),
  };
}

/** How late each flash after the first is against its beep, in milliseconds. */
function pictureDelaysMs(path: string): number[] {
  const { flashes, beeps } = readFlashes(path);
  expect(flashes.length).toBeGreaterThanOrEqual(3);
  // The silence the file ends in counts as one more.
  expect(beeps).toHaveLength(flashes.length + 1);
  return flashes.map((atS, index) =>
    Math.round((atS - Number(beeps[index])) * 1_000),
  );
}

// `-r` alone aired the four faster ads 67 to 198 ms late, and the rest as here.
describe("real FFmpeg clip on its show's frame rate", () => {
  it.each([
    ["a film show", "an NTSC ad", FILM, NTSC],
    ["a 25 fps show", "an NTSC ad", { num: 25, den: 1 }, NTSC],
    ["a 10 fps show", "an NTSC ad", { num: 10, den: 1 }, NTSC],
    ["a 30 fps show", "a 60 fps ad", { num: 30, den: 1 }, { num: 60, den: 1 }],
    ["an NTSC show", "a film ad", NTSC, FILM],
    ["a 60 fps show", "a film ad", { num: 60, den: 1 }, FILM],
    ["an NTSC show", "a 10 fps ad", NTSC, { num: 10, den: 1 }],
    ["an NTSC show", "an NTSC ad", NTSC, NTSC],
  ])(
    "keeps picture and sound within a frame in %s with %s",
    (_show, _clip, show, own) => {
      const delays = pictureDelaysMs(
        packageClip(makeFlashingClip(own), {
          hasAudio: true,
          sourceFacts: videoFacts(320, 240, { frameRate: own }),
          canvasSource: {
            sourceFacts: videoFacts(640, 480, { frameRate: show }),
            sourceHints: null,
          },
          playDurationMs: AIRTIME_MS,
        }),
      );

      const frameMs = (1_000 * show.den) / show.num;
      for (const delay of delays) {
        expect(Math.abs(delay)).toBeLessThan(frameMs);
      }
    },
    30_000,
  );

  it("keeps them together through many joins of clips raised and lowered in volume", async () => {
    const own = videoFacts(320, 240, { frameRate: NTSC });
    const mediaPath = makeFlashingClip(NTSC);
    const runtime = new SystemRuntime();
    const packager = createFfmpegSignalPackager({
      ffmpegPath,
      hasCatchUpRate,
      logger: silentLogger,
      timers: runtime,
      clock: runtime,
    });
    // Raised to the most a clip is, which every beep is too loud to take in full.
    const gains = [12, -8, 12, 12, -8, 12, -8, 12];

    const capture = await airItems(
      packager,
      gains.map((gainDb) => ({
        item: programSignalItem({
          mediaPath,
          sourceFacts: own,
          canvasSource: {
            sourceFacts: videoFacts(640, 480, { frameRate: FILM }),
            sourceHints: null,
          },
          clipLoudness: { ownLufs: -24 - gainDb, programLufs: -24 },
          playDurationMs: 4_000,
        }),
        airtimeMs: 4_000,
      })),
    );

    const path = join(directory, "joins.ts");
    await writeFile(path, capture);
    const { flashes, beeps } = readFlashes(path);
    // Two in each clip, less the one the broadcast opens on.
    expect(flashes.length).toBeGreaterThanOrEqual(2 * gains.length - 2);
    for (const flash of flashes) {
      const gap = Math.min(...beeps.map((beep) => Math.abs(beep - flash)));
      expect(gap).toBeLessThan(FILM.den / FILM.num);
    }
  }, 60_000);
});
