import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeProcess, FakeProcessSpawner } from "../../testing/fake-process.js";
import { soundReport } from "../../testing/sound-report.js";
import { BreakDetectionError } from "../break-detection-error.js";
import type { BreakDetectionFacts } from "../contracts.js";
import { FfmpegStartError } from "../ffmpeg-start-error.js";
import { detectSilences } from "./detect-silences.js";

const MEDIA_PATH = "/media/Show é S01E01.mkv";
const EPISODE: BreakDetectionFacts = {
  durationMs: 1_320_000,
  hasAudio: true,
  isMovie: false,
};

let spawner: FakeProcessSpawner;
let child: FakeProcess;
let stop: AbortController;

beforeEach(() => {
  spawner = new FakeProcessSpawner();
  child = new FakeProcess();
  spawner.enqueue(child);
  stop = new AbortController();
});

afterEach(() => {
  vi.useRealTimers();
});

// Starts one detection on the fake child.
const detect = (
  facts: Partial<BreakDetectionFacts> = {},
  onRunFailed?: () => void,
) =>
  detectSilences(
    MEDIA_PATH,
    { ...EPISODE, ...facts },
    { ffmpegPath: "/opt/ffmpeg/ffmpeg", spawner, onRunFailed },
    stop,
  );

describe("detectSilences", () => {
  it("listens to the first audio stream in one decode without the picture", async () => {
    const detection = detect();
    child.stderr.write("Input #0\n");
    child.exit({ code: 0, signal: null });
    await detection;

    expect(spawner.spawnCalls).toEqual([
      {
        command: "/opt/ffmpeg/ffmpeg",
        args: [
          ...["-nostdin", "-nostats", "-v", "info", "-i", MEDIA_PATH],
          ...["-map", "0:a:0", "-af"],
          "silencedetect=n=-45dB:d=0.3,ametadata@quiet=mode=print," +
            "ametadata=mode=delete," +
            "silencedetect=n=-60dB:d=0.1,ametadata@deep=mode=print," +
            "ebur128=framelog=quiet",
          ...["-f", "null", "-"],
        ],
      },
    ]);
  });

  it("ranks silences read across chunk and line ending boundaries", async () => {
    const detection = detect();
    const report = `Input #0, from '${MEDIA_PATH}':\n${soundReport(
      [
        [300, 301],
        [600, 602],
        [1_300, 1_301],
      ],
      [[300.5, 301]],
      "-23.0",
    )}`;
    const bytes = Buffer.from(report.replaceAll("\n", "\r\n"));
    for (let at = 0; at < bytes.length; at += 7) {
      child.stderr.write(bytes.subarray(at, at + 7));
    }
    child.exit({ code: 0, signal: null });

    await expect(detection).resolves.toEqual({
      silences: [
        { startMs: 300_000, endMs: 301_000, deepMs: 500 },
        { startMs: 600_000, endMs: 602_000, deepMs: 0 },
      ],
      loudnessLufs: -23,
    });
  });

  it("loses none of 2,000 silences", async () => {
    const detection = detect({ durationMs: 3 * 60 * 60_000 });
    const stretches = Array.from(
      { length: 2_000 },
      (_, index): [number, number] => [200 + index * 5, 201 + index * 5],
    );
    const report = soundReport(stretches, stretches, "-23.0");
    // Far more than the runner's retained stderr, so the tail cannot hold it.
    expect(report.length).toBeGreaterThan(512 * 1024);
    child.stderr.write(report);
    child.exit({ code: 0, signal: null });

    const found = await detection;
    expect(found?.silences).toHaveLength(2_000);
    expect(found?.silences.every(({ deepMs }) => deepMs === 1_000)).toBe(true);
  });

  it("starts nothing for a file with no audio", async () => {
    await expect(detect({ hasAudio: false })).resolves.toEqual({
      silences: [],
      loudnessLufs: null,
    });
    expect(spawner.spawnCalls).toEqual([]);
  });

  it("starts nothing when already stopped", async () => {
    stop.abort("cancelled");

    await expect(detect()).resolves.toBeUndefined();
    expect(spawner.spawnCalls).toEqual([]);
  });

  it("stops FFmpeg and gives no answer, even from a clean exit", async () => {
    let settled = false;
    const detection = detect().finally(() => (settled = true));
    stop.abort("cancelled");
    expect(child.terminationSignals).toEqual(["SIGTERM"]);
    await Promise.resolve();
    expect(settled).toBe(false);

    child.stderr.write(soundReport([[300, 301]], [], "-23.0"));
    child.exit({ code: 0, signal: null });
    await expect(detection).resolves.toBeUndefined();
  });

  it.each([
    {
      exit: { code: 183, signal: null },
      message: "FFmpeg exited with code 183: Invalid data found",
    },
    {
      exit: { code: null, signal: "SIGSEGV" as const },
      message: "FFmpeg was terminated by SIGSEGV: Invalid data found",
    },
  ])("rejects with the reason: $message", async ({ exit, message }) => {
    const detection = detect();
    child.stderr.write("Invalid data found\n");
    child.exit(exit);

    await expect(detection).rejects.toEqual(new BreakDetectionError(message));
  });

  it("rejects when FFmpeg cannot be started", async () => {
    const detection = detect();
    child.fail(new Error("spawn ENOENT"));

    await expect(detection).rejects.toThrow(FfmpegStartError);
    await expect(detection).rejects.toThrow(
      "FFmpeg could not be started: spawn ENOENT",
    );
  });

  it.each([
    { how: "another processor's", exit: { code: 2, signal: null } },
    { how: "a cut off", exit: { code: null, signal: "SIGSEGV" as const } },
  ])(
    "tells $how FFmpeg, which has no version, from a bad file",
    async (broken) => {
      spawner.isProgramDamaged = true;
      const detection = detect();
      child.stderr.write('Syntax error: "(" unexpected\n');
      child.exit(broken.exit);

      await expect(detection).rejects.toThrow(FfmpegStartError);
      await expect(detection).rejects.toThrow("it does not work at all");
      expect(spawner.spawnCalls.at(-1)?.args).toEqual(["-version"]);
    },
  );

  it("takes a clean exit without a word for no working FFmpeg", async () => {
    const detection = detect();
    child.exit({ code: 0, signal: null });

    await expect(detection).rejects.toThrow(FfmpegStartError);
  });

  it("tells that the run failed before it asks for the version", async () => {
    const spawnedByThen: number[] = [];
    const detection = detect({}, () =>
      spawnedByThen.push(spawner.spawnCalls.length),
    );
    child.exit({ code: 1, signal: null });

    await expect(detection).rejects.toThrow(BreakDetectionError);
    expect(spawnedByThen).toEqual([1]);
    expect(spawner.spawnCalls).toHaveLength(2);
  });

  it("takes an FFmpeg that never says its version for one that does not work", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const asked = new FakeProcess();
    const versionSpawner = { spawn: vi.fn(() => asked) };
    const detection = detectSilences(
      MEDIA_PATH,
      EPISODE,
      { ffmpegPath: "ffmpeg", spawner, versionSpawner },
      stop,
    );
    const rejection = expect(detection).rejects.toEqual(
      new FfmpegStartError(
        "it does not work at all: asked for its version, it gave none within " +
          "30 seconds (FFmpeg exited with code 1)",
      ),
    );
    child.exit({ code: 1, signal: null });
    await vi.waitFor(() => expect(versionSpawner.spawn).toHaveBeenCalledOnce());

    vi.advanceTimersByTime(30_000);
    expect(asked.terminationSignals).toEqual(["SIGTERM"]);
    asked.exit({ code: null, signal: "SIGTERM" });

    await rejection;
    expect(spawner.spawnCalls).toHaveLength(1);
  });

  it("gives no answer once stopped while it asks for the version", async () => {
    const detection = detect();
    child.exit({ code: 1, signal: null });
    await expect.poll(() => spawner.spawnCalls.length).toBe(2);
    stop.abort("cancelled");

    await expect(detection).resolves.toBeUndefined();
  });

  it.each([126, 127])(
    "tells code %i, of a program that could not start FFmpeg, from a bad file",
    async (code) => {
      const detection = detect();
      child.stderr.write("ionice: failed to execute ffmpeg\n");
      child.exit({ code, signal: null });

      await expect(detection).rejects.toThrow(FfmpegStartError);
    },
  );
});
