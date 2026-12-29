import { describe, expect, it } from "vitest";

import { FakeClock } from "../../testing/fake-clock.js";
import { FakeProcess, FakeProcessSpawner } from "../../testing/fake-process.js";
import { RecordingLogger } from "../../testing/recording-logger.js";
import { settlePromises } from "../../testing/settle-promises.js";
import { detectCatchUpRate } from "./detect-catch-up-rate.js";
import { FFMPEG_CHECK_LIMIT_MS } from "./run-ffmpeg-check.js";

/** Starts the check over one scripted FFmpeg, or none that can be started. */
function startCheck(child?: FakeProcess) {
  const clock = new FakeClock();
  const spawner = new FakeProcessSpawner();
  const logger = new RecordingLogger();
  if (child !== undefined) spawner.enqueue(child);
  const result = detectCatchUpRate({
    spawner,
    timers: clock,
    logger,
    ffmpegPath: "/opt/ffmpeg",
  });
  return { clock, spawner, logger, result };
}

describe("detectCatchUpRate", () => {
  it("finds the option when FFmpeg runs with it", async () => {
    const child = new FakeProcess();
    const { clock, spawner, result } = startCheck(child);
    child.exit({ code: 0, signal: null });

    await expect(result).resolves.toBe(true);
    expect(spawner.spawnCalls).toHaveLength(1);
    expect(spawner.spawnCalls[0]?.command).toBe("/opt/ffmpeg");
    expect(spawner.spawnCalls[0]?.args.join(" ")).toContain(
      "-re -readrate_catchup 1000 -f lavfi -i",
    );
    expect(clock.pendingTimerCount).toBe(0);
  });

  it("finds none when FFmpeg refuses it, and logs what it said", async () => {
    const child = new FakeProcess();
    const { logger, result } = startCheck(child);
    child.writeStderr("Unrecognized option 'readrate_catchup'.\n");
    child.exit({ code: 8, signal: null });

    await expect(result).resolves.toBe(false);
    expect(JSON.stringify(logger.infos)).toContain("Unrecognized option");
    expect(logger.warns).toEqual([]);
  });

  it("finds none when FFmpeg cannot be started, and warns why", async () => {
    const { logger, result } = startCheck();

    await expect(result).resolves.toBe(false);
    expect(logger.warns).toEqual([
      {
        message: "signal_catch_up_rate_check_failed",
        context: {
          hasCatchUpRate: false,
          detail: "FFmpeg could not be started: No fake process was arranged",
        },
      },
    ]);
    expect(logger.infos).toEqual([]);
  });

  it("stops an FFmpeg that hangs, so the server still starts", async () => {
    const child = new FakeProcess();
    const { clock, logger, result } = startCheck(child);

    clock.advanceBy(FFMPEG_CHECK_LIMIT_MS);
    await settlePromises(3);
    expect(child.terminationSignals).toEqual(["SIGTERM"]);
    child.exit({ code: null, signal: "SIGTERM" });

    await expect(result).resolves.toBe(false);
    expect(logger.warns).toEqual([
      {
        message: "signal_catch_up_rate_check_failed",
        context: {
          hasCatchUpRate: false,
          detail: "did not finish within 5 seconds",
        },
      },
    ]);
  });
});
