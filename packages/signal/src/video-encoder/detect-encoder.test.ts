import { describe, expect, it } from "vitest";

import { FakeClock } from "../testing/fake-clock.js";
import { FakeProcess, FakeProcessSpawner } from "../testing/fake-process.js";
import { RecordingLogger } from "../testing/recording-logger.js";
import { settlePromises } from "../testing/settle-promises.js";
import { trackSettlement } from "../testing/settlement-flag.js";
import { detectEncoder } from "./detect-encoder.js";

const NODE = "/dev/dri/renderD128";
const SECOND_NODE = "/dev/dri/renderD129";

/** Ends an encode cleanly, reporting `speed` the way FFmpeg's progress does. */
const finishesAt =
  (speed: string) =>
  (process: FakeProcess): void => {
    process.writeStdout("speed=N/A\nprogress=continue\n");
    process.writeStdout(`speed=${speed}\nprogress=end\n`);
    process.exit({ code: 0, signal: null });
  };

/** Ends an encode with an error, whose last line says why. */
const failsWith =
  (lastLine: string) =>
  (process: FakeProcess): void => {
    process.writeStderr(`first detail\n${lastLine}\n`);
    process.exit({ code: 1, signal: null });
  };

/** Starts a check over the given nodes, with one fake child per expected encode. */
function startCheck(renderNodes: string[], childCount: number) {
  const clock = new FakeClock();
  const spawner = new FakeProcessSpawner();
  const logger = new RecordingLogger();
  const abort = new AbortController();
  const children = Array.from({ length: childCount }, () => new FakeProcess());
  for (const child of children) spawner.enqueue(child);

  const result = detectEncoder(
    {
      spawner,
      timers: clock,
      logger,
      ffmpegPath: "/opt/ffmpeg",
      listRenderNodes: async () => renderNodes,
    },
    abort.signal,
  );
  return {
    clock,
    spawner,
    logger,
    abort,
    children,
    result,
    /** What each encode so far ran on: its device or encoder, and its size. */
    encodes: () =>
      spawner.spawnCalls.map(({ args }) => {
        const joined = args.join(" ");
        return [
          /vaapi=va:(\S+)/.exec(joined)?.[1] ?? "h264_nvenc",
          Number(/size=\d+x(\d+)/.exec(joined)?.[1]),
        ];
      }),
  };
}

/** Runs a whole check, ending each encode in turn once it alone is running. */
async function runCheck(
  renderNodes: string[],
  endings: ((process: FakeProcess) => void)[],
) {
  const check = startCheck(renderNodes, endings.length);
  for (const [index, end] of endings.entries()) {
    await settlePromises(3);
    expect(check.spawner.spawnCalls).toHaveLength(index + 1);
    end(check.children[index]);
  }
  const result = await check.result;
  expect(check.clock.pendingTimerCount).toBe(0);
  return { ...check, result };
}

describe("detectEncoder", () => {
  it("picks VAAPI first and never tries NVENC", async () => {
    const { result, encodes, spawner } = await runCheck(
      [NODE],
      [finishesAt("2.81x"), finishesAt("1.66x"), finishesAt("0.75x")],
    );

    expect(result).toEqual({
      encoder: { name: "h264_vaapi", device: NODE },
      maxCeiling: 1440,
      candidates: [
        {
          name: "h264_vaapi",
          status: "works",
          detail: `${NODE}: 2.81 times real time`,
        },
      ],
    });
    expect(encodes()).toEqual([
      [NODE, 1080],
      [NODE, 1440],
      [NODE, 2160],
    ]);
    expect(spawner.spawnCalls[0]?.command).toBe("/opt/ffmpeg");
  });

  it("falls to the next render node, then to NVENC", async () => {
    const { result, encodes } = await runCheck(
      [NODE, SECOND_NODE],
      [
        failsWith("Invalid argument"),
        finishesAt("1.49x"),
        finishesAt("12.3x"),
        finishesAt("1.4x"),
      ],
    );

    expect(result).toEqual({
      encoder: { name: "h264_nvenc" },
      maxCeiling: 1080,
      candidates: [
        {
          name: "h264_vaapi",
          status: "failed",
          detail: `${NODE}: Invalid argument`,
        },
        {
          name: "h264_vaapi",
          status: "too_slow",
          detail: `${SECOND_NODE}: 1.49 times real time`,
        },
        {
          name: "h264_nvenc",
          status: "works",
          detail: "12.3 times real time",
        },
      ],
    });
    expect(encodes()).toEqual([
      [NODE, 1080],
      [SECOND_NODE, 1080],
      ["h264_nvenc", 1080],
      ["h264_nvenc", 1440],
    ]);
  });

  it("uses the second render node when the first cannot encode", async () => {
    const { result } = await runCheck(
      [NODE, SECOND_NODE],
      [failsWith("no"), finishesAt("3x"), finishesAt("1x")],
    );

    expect(result.encoder).toEqual({
      name: "h264_vaapi",
      device: SECOND_NODE,
    });
  });

  it("reports software when nothing works, logging FFmpeg's last line", async () => {
    const { result, logger } = await runCheck(
      [],
      [failsWith("Cannot load libcuda.so.1")],
    );

    expect(result).toEqual({
      encoder: null,
      maxCeiling: 1080,
      candidates: [
        {
          name: "h264_nvenc",
          status: "failed",
          detail: "Cannot load libcuda.so.1",
        },
      ],
    });
    expect(logger.infos).toEqual([
      {
        message: "signal_encoder_check_failed",
        context: {
          name: "h264_nvenc",
          height: 1080,
          status: "failed",
          detail: "Cannot load libcuda.so.1",
        },
      },
    ]);
  });

  it.each([
    ["1.49x", "1080p", 1080, 1],
    ["1.5x", "1440p", 1440, 2],
  ])(
    "at %s for 1440p stops with a largest ceiling of %s",
    async (speed, _label, maxCeiling, largerEncodes) => {
      const endings = [finishesAt("9x"), finishesAt(speed), finishesAt("1x")];
      const { result } = await runCheck(
        [NODE],
        endings.slice(0, 1 + largerEncodes),
      );

      expect(result.maxCeiling).toBe(maxCeiling);
    },
  );

  it("offers 4K when every size is fast enough", async () => {
    const { result } = await runCheck(
      [NODE],
      // FFmpeg pads short speeds and writes very large ones with an exponent.
      [finishesAt("1e+03x"), finishesAt(" 1.7x"), finishesAt("   2x")],
    );

    expect(result.maxCeiling).toBe(2160);
  });

  it("does not trust a clean exit that reports no speed", async () => {
    const { result } = await runCheck([], [finishesAt("N/A")]);

    expect(result.candidates[0]).toMatchObject({
      status: "failed",
      detail: "FFmpeg reported no encoding speed",
    });
  });

  it("reports an FFmpeg that cannot be started", async () => {
    const { result } = await runCheck(
      [],
      [(process) => process.fail(new Error("spawn ENOENT"))],
    );

    expect(result.candidates[0]?.detail).toBe(
      "FFmpeg could not be started: spawn ENOENT",
    );
  });

  it("ends an encode at five seconds and waits for it before the next", async () => {
    const { clock, children, spawner, result } = startCheck([NODE], 2);
    await settlePromises();
    clock.advanceBy(4_999);
    await settlePromises();
    expect(children[0].terminationSignals).toEqual([]);

    clock.advanceBy(1);
    await settlePromises(3);
    expect(children[0].terminationSignals).toEqual(["SIGTERM"]);
    expect(spawner.spawnCalls).toHaveLength(1);

    children[0].exit({ code: 255, signal: null });
    await settlePromises(3);
    failsWith("no")(children[1]);
    expect((await result).candidates[0]).toEqual({
      name: "h264_vaapi",
      status: "timed_out",
      detail: `${NODE}: did not finish within 5 seconds`,
    });
    expect(clock.pendingTimerCount).toBe(0);
  });

  it("goes on after an encode that outlives SIGKILL, and says so", async () => {
    const { clock, children, logger, result } = startCheck([NODE], 2);
    await settlePromises();
    for (const delayMs of [5_000, 1_000, 1_000]) {
      clock.advanceBy(delayMs);
      await settlePromises(3);
    }
    expect(children[0].terminationSignals).toEqual(["SIGTERM", "SIGKILL"]);

    failsWith("no")(children[1]);
    expect((await result).candidates[0]?.status).toBe("timed_out");
    expect(logger.errors).toHaveLength(1);
  });

  it.each([0, 1, 2])(
    "cancelled during encode %i, it ends that one and starts no other",
    async (cancelledIndex) => {
      const { abort, children, spawner, clock, result } = startCheck([NODE], 3);
      const settlement = trackSettlement(result);
      for (const child of children.slice(0, cancelledIndex)) {
        await settlePromises(3);
        finishesAt("2x")(child);
      }
      await settlePromises(3);

      abort.abort();
      await settlePromises(3);
      const child = children[cancelledIndex];
      expect(child.terminationSignals).toEqual(["SIGTERM"]);
      expect(settlement.settled).toBe(false);

      child.exit({ code: 255, signal: null });
      await expect(result).rejects.toBe(abort.signal.reason);
      expect(spawner.spawnCalls).toHaveLength(cancelledIndex + 1);
      expect(clock.pendingTimerCount).toBe(0);
    },
  );

  it("starts nothing when cancelled while devices are being listed", async () => {
    const { abort, spawner, result } = startCheck([NODE], 0);
    abort.abort();

    await expect(result).rejects.toBe(abort.signal.reason);
    expect(spawner.spawnCalls).toEqual([]);
  });
});
