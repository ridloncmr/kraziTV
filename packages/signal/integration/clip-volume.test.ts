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
  TONE_IN_EVERY_SPEAKER,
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

  it.each(["stereo", "surround"] as const)(
    "never overloads the sound of a quiet clip with loud peaks it raises in %s",
    async (sound) => {
      // Mostly near silence, with bursts at almost full scale in every speaker,
      // which mixing down to stereo adds together, at a rate that is converted.
      const mediaPath = join(directory, `peaks-${sound}.mkv`);
      const burst = "if(lt(mod(t\\,1)\\,0.05)\\,0.9\\,0.01)";
      runFfmpeg(
        [
          ...["-y", "-f", "lavfi", "-i", "testsrc=s=320x240:r=30:d=6"],
          ...["-f", "lavfi", "-i"],
          `aevalsrc=${burst}*(2*random(0)-1):s=44100:d=6`,
          ...[...TONE_IN_EVERY_SPEAKER, "-c:v", "libx264"],
          ...["-c:a", "pcm_s16le", mediaPath],
        ],
        "FFmpeg could not generate the clip with loud peaks",
      );

      const aired = packageClip(
        mediaPath,
        {
          hasAudio: true,
          sourceFacts: FACTS,
          canvasSource: { sourceFacts: FACTS, sourceHints: null },
          clipLoudness: { ownLufs: -40, programLufs: -20 },
          playDurationMs: ITEM_MS,
        },
        { ...DEFAULT_BROADCAST_PROFILE, sound },
      );

      const peak = peakDb(await readFile(aired));
      // Raised to the limit, so the peaks were held down rather than left low.
      expect(peak).toBeGreaterThan(-6);
      expect(peak).toBeLessThan(0);
    },
    30_000,
  );
});
