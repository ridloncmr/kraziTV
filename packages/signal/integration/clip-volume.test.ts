import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createFfmpegSignalPackager,
  DEFAULT_BROADCAST_PROFILE,
  SystemRuntime,
} from "../src/index.js";
import { programSignalItem } from "../src/testing/program-signal-item.js";
import { airItems } from "./aired-items.js";
import { loudnessLufs, peakDb } from "./captured-sound.js";
import {
  ffmpegPath,
  hasCatchUpRate,
  makeTonedClip,
  packageClip,
  runFfmpeg,
  silentLogger,
  videoFacts,
} from "./real-ffmpeg.js";

const ITEM_MS = 4_000;
const FACTS = videoFacts(320, 240);

let directory: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  directory = await mkdtemp(join(tmpdir(), "krazitv-clip-volume-"));
});

afterAll(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
});

/** Six different speakers, which a stereo channel mixes together. */
const SPEAKERS =
  "'0.02*(2*random(0)-1)|0.02*(2*random(1)-1)|0.1*(2*random(2)-1)|0.04*sin(2*PI*50*t)|0.012*(2*random(3)-1)|0.012*(2*random(4)-1)':c=5.1";
const DRUM =
  "0.9*sin(2*PI*180*t)*exp(-30*mod(t,0.5))+0.5*(2*random(0)-1)*exp(-60*mod(t+0.25,0.5))";
const DRUMS = `'${DRUM}|${DRUM}'`;
/** Passes full scale once a stereo channel mixes it down, as a loud 5.1 ad can. */
const LOUD_MIX = `'${[700, 701, 900, 60, 1_100, 1_300]
  .map(
    (hz) => `0.5*(sin(2*PI*220*t)+0.6*sin(2*PI*${hz}*t))*(0.6+0.4*sin(4*PI*t))`,
  )
  .join("|")}':c=5.1`;

/** Near silence with a short burst of noise every second. */
function bursts(level: number): string {
  const burst = `if(lt(mod(t,1),0.05),${level},0.003)*(2*random(0)-1)`;
  return `'${burst}|${burst}'`;
}

/** Makes a six-second file of a generated sound, and measures it. */
async function makeSound(name: string, source: string, codec: string) {
  const mediaPath = join(directory, `${name}.mkv`);
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i", "testsrc=s=320x240:r=30:d=6"],
      ...["-f", "lavfi", "-i", `aevalsrc=${source}:s=48000:d=6`],
      ...["-c:v", "libx264", "-c:a", codec, mediaPath],
    ],
    `FFmpeg could not generate ${name}`,
  );
  return { mediaPath, lufs: loudnessLufs(await readFile(mediaPath)) };
}

/** Airs a clip in a show louder than it by `gainDb`, which is then its gain. */
async function airAt(
  { mediaPath, lufs }: { mediaPath: string; lufs: number },
  gainDb: number,
  sound: "stereo" | "surround" = "stereo",
): Promise<Buffer> {
  return readFile(
    packageClip(
      mediaPath,
      {
        hasAudio: true,
        sourceFacts: FACTS,
        canvasSource: { sourceFacts: FACTS, sourceHints: null },
        clipLoudness: { ownLufs: lufs, programLufs: lufs + gainDb },
        playDurationMs: ITEM_MS,
      },
      { ...DEFAULT_BROADCAST_PROFILE, sound },
    ),
  );
}

/** Makes a toned file at a volume, and measures it as the break scan would. */
async function makeAtVolume(name: string, volumeDb: number) {
  const mediaPath = join(directory, `${name}.mkv`);
  makeTonedClip(
    mediaPath,
    "testsrc=s=320x240:r=30",
    { seconds: ITEM_MS / 1_000 + 2 },
    ...["-af", `volume=${volumeDb}dB`],
  );
  return { mediaPath, lufs: loudnessLufs(await readFile(mediaPath)) };
}

describe("real FFmpeg clip volume", () => {
  it("airs a clip 12 dB louder than its show, and one 9 dB quieter, as loud as the show", async () => {
    const show = await makeAtVolume("show", -10);
    const loud = await makeAtVolume("loud", 2);
    const quiet = await makeAtVolume("quiet", -19);
    expect(loud.lufs - show.lufs).toBeCloseTo(12, 0);
    expect(quiet.lufs - show.lufs).toBeCloseTo(-9, 0);
    const canvasSource = { sourceFacts: FACTS, sourceHints: null };
    const runtime = new SystemRuntime();
    const packager = createFfmpegSignalPackager({
      ffmpegPath,
      hasCatchUpRate,
      logger: silentLogger,
      timers: runtime,
      clock: runtime,
    });

    const capture = await airItems(
      packager,
      [show, loud, quiet, show].map((file) => ({
        item: programSignalItem({
          mediaPath: file.mediaPath,
          sourceFacts: FACTS,
          playDurationMs: ITEM_MS,
          ...(file === show
            ? {}
            : {
                canvasSource,
                clipLoudness: { ownLufs: file.lufs, programLufs: show.lufs },
              }),
        }),
        airtimeMs: ITEM_MS,
      })),
    );

    // Each item's middle, clear of the splices.
    const aired = [0, 1, 2, 3].map((index) =>
      loudnessLufs(capture, {
        fromS: (index * ITEM_MS) / 1_000 + 1,
        toS: ((index + 1) * ITEM_MS) / 1_000 - 1,
      }),
    );
    for (const lufs of aired) {
      expect(Math.abs(lufs - show.lufs)).toBeLessThan(2);
    }
  }, 60_000);

  it.each(["pcm_f32le", "flac", "pcm_s16le", "pcm_s24le", "ac3", "aac"])(
    "changes a 5.1 %s clip by exactly its gain on a stereo channel",
    async (codec) => {
      const clip = await makeSound(`speakers-${codec}`, SPEAKERS, codec);
      const kept = loudnessLufs(await airAt(clip, 0));

      for (const gainDb of [-3, 1, 10]) {
        const aired = loudnessLufs(await airAt(clip, gainDb));
        expect(Math.abs(aired - kept - gainDb)).toBeLessThan(0.3);
      }
    },
    60_000,
  );

  it.each([
    ["drum hits", DRUMS, "stereo"],
    ["drum hits in 5.1", DRUMS, "surround"],
    ["bursts of noise", bursts(0.9), "stereo"],
    ["bursts of noise in 5.1", bursts(0.9), "surround"],
    ["a loud 5.1 file", LOUD_MIX, "stereo"],
  ] as const)(
    "never airs %s near full scale quieter, or with higher peaks, for being raised",
    async (_label, source, sound) => {
      const clip = await makeSound(`near-full-${sound}`, source, "pcm_f32le");
      const kept = await airAt(clip, 0, sound);

      for (const gainDb of [0.1, 1, 6, 12]) {
        const raised = await airAt(clip, gainDb, sound);
        expect(loudnessLufs(raised)).toBeGreaterThan(loudnessLufs(kept) - 0.3);
        // AAC alone moves them this much: noise that went in with the same peak
        // came out up to 1.6 dB apart.
        expect(peakDb(raised)).toBeLessThan(Math.max(0, peakDb(kept)) + 2);
      }
    },
    60_000,
  );

  it("airs a clip with high peaks within 2 dB of a show 1 dB louder", async () => {
    const clip = await makeSound("drums", DRUMS, "pcm_f32le");

    const aired = loudnessLufs(await airAt(clip, 1));

    expect(Math.abs(aired - (clip.lufs + 1))).toBeLessThan(2);
  }, 60_000);

  it.each(["stereo", "surround"] as const)(
    "keeps bursts of noise under full scale when it raises them the most in %s",
    async (sound) => {
      const clip = await makeSound(`quiet-${sound}`, bursts(0.3), "pcm_f32le");

      const peak = peakDb(await airAt(clip, 12, sound));

      // Raised as far as they may go, so something held them.
      expect(peak).toBeGreaterThan(-7);
      expect(peak).toBeLessThan(0);
    },
    60_000,
  );
});
