import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  NodeProcessSpawner,
  type ProcessExit,
  type ProcessSpawner,
} from "@krazitv/process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { BreakDetectionFacts } from "../src/break-detection/contracts.js";
import { detectBreaks } from "../src/break-detection/detect-breaks.js";
import { deriveBreakPoints } from "../src/break-detection/trust/derive-break-points.js";

const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";

const EPISODE: BreakDetectionFacts = {
  durationMs: 600_000,
  hasAudio: true,
  isMovie: false,
};

// What happens in the fixture, in seconds from its start. Its keyframes are 10
// seconds apart, on the whole tens, and a show's first and last 180 seconds
// are ignored.
const FADES = [
  [100, 102], // Silent, but too near the start to matter.
  [204, 206], // Silent.
  [386, 388], // Silent.
] as const;
const DARK_SCENES = [
  [245, 247], // Reaches into the picture decoded around the next silence.
  [281, 283], // Ends just before the picture decoded around a silence.
  [288.7, 289.7], // Starts just after it.
  [325, 345], // Nowhere near a silence.
] as const;
const SILENCES = [
  [100.5, 101.5],
  [204.5, 205.5],
  [248, 249], // Over a picture.
  [285, 287], // Over a picture.
  [386.5, 387.5],
] as const;

/** Two seconds of full black, and the nearly black end of the fade either side. */
const FADE_BLACK_S = 2.3;
/** How far an instant may be from the fixture's: two frames. */
const TOLERANCE_MS = 200;
const TEST_TIMEOUT_MS = 60_000;

let fixtureDirectory: string;
let episodePath: string;
let mpegTsPath: string;
let noAudioPath: string;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-breaks-"));
  episodePath = join(fixtureDirectory, "episode.mkv");
  mpegTsPath = join(fixtureDirectory, "episode.ts");
  noAudioPath = join(fixtureDirectory, "no-audio.mkv");

  const during = ([start, end]: readonly [number, number]) =>
    `between(t,${start},${end})`;
  const picture = [
    // Each fade takes a second either side of its black.
    ...FADES.flatMap(([start, end]) => [
      `fade=t=out:st=${start - 1}:d=1:enable='${during([start - 1, end])}'`,
      `fade=t=in:st=${end}:d=1:enable='${during([end, end + 1])}'`,
    ]),
    `drawbox=c=black:t=fill:enable='${DARK_SCENES.map(during).join("+")}'`,
  ];
  runFfmpeg(
    [
      ...["-f", "lavfi", "-i", "testsrc2=s=320x240:r=10:d=600"],
      ...["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:d=600"],
      ...["-vf", picture.join(",")],
      ...["-af", `volume=0:enable='${SILENCES.map(during).join("+")}'`],
      ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"],
      ...["-g", "100", "-sc_threshold", "0", "-c:a", "ac3", episodePath],
    ],
    "FFmpeg could not generate the episode fixture",
  );
  for (const [path, output] of [
    // FFmpeg seeks these to the next keyframe, not the one before.
    [mpegTsPath, ["-map", "0"]],
    [noAudioPath, ["-map", "0:v"]],
  ] as const) {
    runFfmpeg(
      ["-i", episodePath, ...output, "-c", "copy", path],
      `FFmpeg could not copy the fixture to ${path}`,
    );
  }
}, 120_000);

afterAll(async () => {
  if (fixtureDirectory) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

describe("detectBreaks on real FFmpeg", { timeout: TEST_TIMEOUT_MS }, () => {
  it.each([
    { container: "Matroska", path: () => episodePath },
    { container: "MPEG-TS", path: () => mpegTsPath },
  ])("trusts only the silent fades of a $container file", async ({ path }) => {
    const detection = await check(path());

    expect(detection?.candidates).toEqual([
      {
        instantMs: around(205),
        blackMs: around(FADE_BLACK_S),
        silenceMs: around(1),
      },
      // The part of the dark scene that was decoded, and the silence after it.
      { instantMs: around(246.75), blackMs: around(0.5), silenceMs: null },
      { instantMs: around(248.5), blackMs: 0, silenceMs: around(1) },
      { instantMs: around(286), blackMs: 0, silenceMs: around(2) },
      {
        instantMs: around(387),
        blackMs: around(FADE_BLACK_S),
        silenceMs: around(1),
      },
    ]);
    expect(detection?.loudnessLufs).toBeGreaterThan(-30);
    expect(detection?.loudnessLufs).toBeLessThan(-10);
    expect(detection?.tookMs).toBeGreaterThan(0);
    expect(trustOf(detection?.candidates)).toEqual([
      { instantMs: around(205), trust: "trusted" },
      { instantMs: around(246.75), trust: "possible" },
      { instantMs: around(387), trust: "trusted" },
    ]);
  });

  it("finds only possible breaks in a file with no audio", async () => {
    const detection = await check(noAudioPath, { hasAudio: false });

    // The only other keyframe in the dark is too near the start to matter.
    expect(detection).toMatchObject({
      candidates: [
        { instantMs: around(330), blackMs: around(20), silenceMs: null },
      ],
      loudnessLufs: null,
    });
    expect(trustOf(detection?.candidates)).toEqual([
      { instantMs: around(330), trust: "possible" },
    ]);
  });

  it("leaves no FFmpeg process when stopped mid-file", async () => {
    const stop = new AbortController();
    const exits: Promise<ProcessExit>[] = [];
    let runningAtStop: string[] = [];
    const node = new NodeProcessSpawner();
    const spawner: ProcessSpawner = {
      // Stops at the first silence, with most of the file still to hear.
      spawn: (request) => {
        const child = node.spawn(request);
        exits.push(child.exited);
        child.stderr.on("data", (chunk: Buffer) => {
          if (stop.signal.aborted || !chunk.includes("silence_start")) return;
          runningAtStop = ffmpegProcesses();
          stop.abort("cancelled");
        });
        return child;
      },
    };

    await expect(
      check(episodePath, {}, spawner, stop),
    ).resolves.toBeUndefined();

    expect(runningAtStop).toHaveLength(1);
    expect(ffmpegProcesses()).toEqual([]);
    expect(exits).toHaveLength(1);
    // An exit code of 0 would mean FFmpeg had finished the file.
    await expect(exits[0]).resolves.not.toMatchObject({ code: 0 });
  });
});

/** Checks one fixture as an episode, with real FFmpeg. */
function check(
  path: string,
  facts: Partial<BreakDetectionFacts> = {},
  spawner: ProcessSpawner = new NodeProcessSpawner(),
  stop = new AbortController(),
) {
  return detectBreaks(
    path,
    { ...EPISODE, ...facts },
    { ffmpegPath, spawner },
    stop,
  );
}

/** What the trust rules make of evidence from a file with no chapter marks. */
function trustOf(
  candidates: Parameters<typeof deriveBreakPoints>[0]["candidates"] = [],
) {
  return deriveBreakPoints(
    {
      candidates,
      chapters: [],
      edits: { addedMs: [], removedMs: [], noBreaks: false },
    },
    EPISODE,
  ).map(({ instantMs, trust }) => ({ instantMs, trust }));
}

/** Matches milliseconds close to a time in the fixture. */
function around(seconds: number): unknown {
  const expectedMs = seconds * 1_000;
  return expect.toSatisfy(
    (ms: number) => Math.abs(ms - expectedMs) <= TOLERANCE_MS,
    `about ${expectedMs} ms`,
  );
}

/** The command lines of FFmpeg processes still reading this suite's fixtures. */
function ffmpegProcesses(): string[] {
  return execFileSync("ps", ["-ww", "-A", "-o", "args="], { encoding: "utf8" })
    .split("\n")
    .filter((args) => args.includes(`-i ${fixtureDirectory}`));
}

/**
 * Runs FFmpeg to its end. A missing or failing one stops the suite loudly,
 * because running it is the explicit opt-in.
 */
function runFfmpeg(args: readonly string[], failure: string): void {
  const result = spawnSync(
    ffmpegPath,
    ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", ...args],
    { encoding: "utf8", shell: false, windowsHide: true },
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `${failure}: ${result.stderr?.trim() || result.error?.message}`,
      { cause: result.error },
    );
  }
}
