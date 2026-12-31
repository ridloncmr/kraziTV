import { describe, expect, it } from "vitest";

import { SignalError } from "../../../errors.js";
import { FakeClock } from "../../../testing/fake-clock.js";
import {
  FakeProcess,
  FakeProcessSpawner,
} from "../../../testing/fake-process.js";
import { offAirSignalItem } from "../../../testing/off-air-signal-item.js";
import { MarkerReadinessInspector } from "../../../testing/marker-readiness-inspector.js";
import { packagingPlan } from "../../../testing/packaging-plan.js";
import { RecordingLogger } from "../../../testing/recording-logger.js";
import { transportPacket } from "../../../testing/transport-packet.js";
import { settlePromises } from "../../../testing/settle-promises.js";
import { FfmpegProcess } from "../../process/ffmpeg-process.js";
import type { ReadinessTimeout } from "./contracts.js";
import { MpegTsBacklogInspector } from "../../mpeg-ts/mpeg-ts-backlog-inspector.js";
import { VIDEO_PID } from "../../mpeg-ts/mpeg-ts-packet-run.js";
import { ProcessBinding } from "./process-binding.js";

const READINESS_TIMEOUT_MS = 1_000;
const STALL_TIMEOUT_MS = 500;

const failureReason = (error: unknown): unknown =>
  error instanceof SignalError ? error.details["reason"] : error;

const createHarness = (
  readinessTimeout: ReadinessTimeout = { overallMs: READINESS_TIMEOUT_MS },
) => {
  const child = new FakeProcess();
  const spawner = new FakeProcessSpawner();
  const timers = new FakeClock();
  spawner.enqueue(child);
  const process = FfmpegProcess.start({
    args: ["-version"],
    spawner,
    timers,
    logger: new RecordingLogger(),
    ffmpegPath: "ffmpeg",
  });
  const events: string[] = [];
  const binding = new ProcessBinding({
    process,
    item: offAirSignalItem(),
    plan: packagingPlan(),
    role: "item",
    held: undefined,
    output: { write: () => undefined },
    inspector: new MarkerReadinessInspector(),
    pictureInspector: new MpegTsBacklogInspector(1, timers, Infinity),
    timers,
    readinessTimeout,
    stallTimeoutMs: STALL_TIMEOUT_MS,
    events: {
      onReady: () => events.push("ready"),
      onPictureReady: () => events.push("picture"),
      onExited: () => events.push("exited"),
      onFailed: (_binding, error) =>
        events.push(`failed:${String(failureReason(error))}`),
      onStalled: () => events.push("stalled"),
    },
  });
  return { child, timers, events, binding };
};

describe("ProcessBinding", () => {
  it("reports the exit before the failure when the process ends before usable output", async () => {
    const { child, timers, events } = createHarness();

    child.exit({ code: 0, signal: null });
    await settlePromises(2);
    timers.advanceBy(READINESS_TIMEOUT_MS);

    expect(events).toEqual(["exited", "failed:premature_exit"]);
  });

  it("stops its timers before reporting a readiness timeout, so nothing fires after", async () => {
    const { child, timers, events } = createHarness();

    timers.advanceBy(READINESS_TIMEOUT_MS);
    child.writeStdout("usable-output");
    await settlePromises();
    timers.advanceBy(STALL_TIMEOUT_MS);

    expect(events).toEqual(["failed:item_readiness_timeout"]);
  });

  it.each([
    { limit: "silence", overallMs: 10_000, failsAfterMs: 1_000 },
    { limit: "overall", overallMs: 1_500, failsAfterMs: 501 },
  ])(
    "restarts only the silence limit on output that is not usable yet, failing at the $limit limit",
    async ({ overallMs, failsAfterMs }) => {
      const { child, timers, events } = createHarness({
        overallMs,
        silenceMs: 1_000,
      });

      timers.advanceBy(999);
      child.writeStdout("not usable yet");
      await settlePromises();
      timers.advanceBy(failsAfterMs - 1);
      expect(events).toEqual([]);

      timers.advanceBy(1);
      expect(events).toEqual(["failed:item_readiness_timeout"]);
    },
  );

  it("keeps the stall timer of a process that exited after usable output, so early media end is caught as silence", async () => {
    const { child, timers, events } = createHarness();

    child.writeStdout("usable-output");
    await settlePromises();
    child.exit({ code: 0, signal: null });
    await settlePromises(2);
    expect(events).toEqual(["ready", "exited"]);

    timers.advanceBy(STALL_TIMEOUT_MS);
    expect(events).toEqual(["ready", "exited", "stalled"]);
  });

  it("reports a picture once, and only after the output is usable", async () => {
    const { child, events } = createHarness();
    const keyframe = transportPacket({ pid: VIDEO_PID, keyframe: true });

    child.writeStdout(transportPacket({ pid: 257, pesStart: true }));
    child.writeStdout(keyframe);
    await settlePromises();
    expect(events).toEqual([]);

    const usable = transportPacket();
    usable.write("usable-output", 20);
    child.writeStdout(usable);
    child.writeStdout(keyframe);
    await settlePromises();
    expect(events).toEqual(["ready", "picture"]);
  });

  it("arms no stall timer once the session stops watching it", async () => {
    const { child, timers, events, binding } = createHarness();

    child.writeStdout("usable-output");
    await settlePromises();
    binding.cancelStallWatch();
    child.writeStdout("more output");
    await settlePromises();
    timers.advanceBy(STALL_TIMEOUT_MS);

    expect(events).toEqual(["ready"]);
  });
});
