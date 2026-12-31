import { describe, expect, it, vi } from "vitest";

import { DEFAULT_BROADCAST_PROFILE } from "../../../krazi-morph/contracts.js";
import type { SignalSession } from "../../../signal-packager/contracts.js";
import { FakeProcess } from "../../../testing/fake-process.js";
import {
  createPackagerHarness,
  initialItem,
  fail,
  stopSession,
  usablePacket,
  VAAPI,
  videoEncoderOf,
  write,
} from "../../../testing/packager-harness.js";
import type { RecordingLogger } from "../../../testing/recording-logger.js";
import { settlePromises } from "../../../testing/settle-promises.js";
import { trackSettlement } from "../../../testing/settlement-flag.js";
import { transportPacket } from "../../../testing/transport-packet.js";
import { VIDEO_PID } from "../../mpeg-ts/mpeg-ts-packet-run.js";
import { EncoderState } from "../../../video-encoder/encoder-state.js";

const nextItem = initialItem({
  scheduleEntryId: "entry-2",
  mediaItemId: "media-2",
  mediaOffsetMs: 7_000,
});

/** A session whose programs encode on the graphics chip unless told otherwise. */
const startOnHardware = (
  later: readonly FakeProcess[],
  options: Parameters<typeof createPackagerHarness>[1] = {},
  profile = DEFAULT_BROADCAST_PROFILE,
) => {
  const encoderEvidence = {
    recordHardwareReady: vi.fn(),
    recordSoftwareRetryReady: vi.fn(),
  };
  const harness = createPackagerHarness(later, {
    currentEncoder: () => VAAPI,
    encoderEvidence,
    ...options,
  });
  const session = harness.packager.start(initialItem(), profile);
  const received: Buffer[] = [];
  session.output.on("data", (chunk: Buffer) => received.push(chunk));
  return {
    ...harness,
    session,
    encoderEvidence,
    /** Everything the broadcast has carried, as text the tests can search. */
    broadcast: () => Buffer.concat(received).toString("latin1"),
    /** What each FFmpeg process so far was started to encode with, or as a card. */
    started: () =>
      harness.spawner.spawnCalls.map(({ args }) =>
        args.join(" ").includes("text=Programming offline")
          ? "card"
          : videoEncoderOf(args),
      ),
  };
};

const warnings = (logger: RecordingLogger): string[] =>
  logger.warns.map(({ message }) => message);

const RETRIED = "signal_item_retried_in_software";
const CARDED = "signal_item_replaced_by_stand_in";

describe("software retry of a hardware item", () => {
  it("replaces a prepared process that fails before its commit, still held for that commit", async () => {
    const [second, retry] = [new FakeProcess(), new FakeProcess()];
    const { child, session, spawner, logger, broadcast, started } =
      startOnHardware([second, retry]);
    await write(child, usablePacket("first"));
    const preparation = await session.prepare(nextItem);

    await fail(second);
    await write(retry, usablePacket("retry"));

    expect(started()).toEqual(["h264_vaapi", "h264_vaapi", "libx264"]);
    const [, hardwareArgs = [], retryArgs = []] = spawner.spawnCalls.map(
      ({ args }) => args,
    );
    const offsetOf = (args: readonly string[]) => args[args.indexOf("-ss") + 1];
    expect(offsetOf(retryArgs)).toBe(offsetOf(hardwareArgs));
    expect(retryArgs).not.toContain("-init_hw_device");
    expect(broadcast()).not.toContain("retry");

    preparation.commit();
    await settlePromises();

    expect(broadcast()).toContain("usable-output retry");
    expect(warnings(logger)).toEqual([RETRIED]);
    expect(logger.warns[0]?.context).toMatchObject({
      scheduleEntryId: "entry-2",
      code: "packaging_failed",
    });
    expect(
      logger.infos.filter(({ message }) => message === "signal_item_planned"),
    ).toMatchObject([
      {},
      {},
      {
        context: {
          reasons: expect.arrayContaining([
            { rule: "encoder", name: "libx264", because: "retry" },
          ]),
        },
      },
    ]);
    await stopSession(session, child, retry);
  });

  it("replaces a first process that fails, keeping the session unready until the retry is", async () => {
    const retry = new FakeProcess();
    const { child, session, spawner, logger, broadcast, started } =
      startOnHardware([retry]);
    const ready = trackSettlement(session.ready);

    await write(child, transportPacket({ fill: 5 }));
    await fail(child);

    expect(started()).toEqual(["h264_vaapi", "libx264"]);
    expect(ready.settled).toBe(false);
    // It starts the session as the failed one did, bursting the backlog.
    const [first = [], again = []] = spawner.spawnCalls.map(({ args }) => args);
    for (const option of ["-readrate_initial_burst", "-ss"]) {
      expect(first).toContain(option);
      expect(again[again.indexOf(option) + 1]).toBe(
        first[first.indexOf(option) + 1],
      );
    }
    expect(again[again.indexOf("-preset") + 1]).toBe("veryfast");

    await write(retry, usablePacket("retry"));
    await session.ready;
    expect(broadcast()).toContain("usable-output retry");
    expect(warnings(logger)).toEqual([RETRIED]);
    await stopSession(session, retry);
  });

  it("makes up for the time a first attempt took, so the boundary does not cut the retry's end", async () => {
    const retry = new FakeProcess();
    const { child, session, spawner, timers } = startOnHardware([retry]);

    timers.advanceBy(4_000);
    await fail(child);

    const bursts = spawner.spawnCalls.map(
      ({ args }) => args[args.indexOf("-readrate_initial_burst") + 1],
    );
    // A quarter second of backlog and three and a half ahead, then four more.
    expect(bursts).toEqual(["3.750", "7.750"]);
    await stopSession(session, retry);
  });

  it("keeps a surround channel in 5.1 when a first and a prepared item are retried", async () => {
    const [retry, second, secondRetry] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, spawner, started } = startOnHardware(
      [retry, second, secondRetry],
      {},
      { ...DEFAULT_BROADCAST_PROFILE, sound: "surround" },
    );

    await fail(child);
    await write(retry, usablePacket("retry"));
    await session.prepare(nextItem);
    await fail(second);

    expect(started()).toEqual([
      "h264_vaapi",
      "libx264",
      "h264_vaapi",
      "libx264",
    ]);
    for (const { args } of spawner.spawnCalls) {
      expect(
        args.slice(args.indexOf("-af"), args.indexOf("-streamid")),
      ).toEqual([
        ...["-af", "aformat=channel_layouts=5.1,apad=pad_dur=3.5"],
        ...["-c:a", "aac", "-ar", "48000", "-ac", "6", "-b:a", "384k"],
      ]);
    }
    await stopSession(session, retry, secondRetry);
  });

  it("retries a first process that exits cleanly with nothing usable", async () => {
    const retry = new FakeProcess();
    const { child, session, logger, started } = startOnHardware([retry]);

    child.exit({ code: 0, signal: null });
    await settlePromises(3);

    expect(started()).toEqual(["h264_vaapi", "libx264"]);
    expect(logger.warns[0]?.context).toMatchObject({
      reason: "premature_exit",
    });
    await stopSession(session, retry);
  });

  it("retries a first process silent for five seconds, but not one still writing", async () => {
    const retry = new FakeProcess();
    const { child, session, timers, started } = startOnHardware([retry]);

    timers.advanceBy(2_000);
    await write(child, transportPacket());
    timers.advanceBy(4_999);
    expect(started()).toEqual(["h264_vaapi"]);

    timers.advanceBy(1);
    expect(started()).toEqual(["h264_vaapi", "libx264"]);
    expect(child.terminationSignals).toEqual(["SIGTERM"]);

    // The hung process ending late must not touch the retry in its place.
    child.exit({ code: null, signal: "SIGTERM" });
    await settlePromises(3);
    expect(started()).toHaveLength(2);
    // Only the worker's startup timeout bounds the retry, as any first process.
    timers.advanceBy(60_000);
    await write(retry, usablePacket("retry"));
    await session.ready;
    await stopSession(session, retry);
  });

  it("retries a first process with nothing usable after eight seconds, whatever it wrote", async () => {
    const retry = new FakeProcess();
    const { child, session, timers, started } = startOnHardware([retry]);

    for (let second = 0; second < 7; second += 1) {
      timers.advanceBy(1_000);
      await write(child, transportPacket());
    }
    timers.advanceBy(999);
    expect(started()).toEqual(["h264_vaapi"]);

    timers.advanceBy(1);
    expect(started()).toEqual(["h264_vaapi", "libx264"]);
    await write(retry, usablePacket("retry"));
    await session.ready;
    await stopSession(session, child, retry);
  });

  it("airs a hardware burst too slow for the whole backlog, rather than retrying it", async () => {
    const harness = createPackagerHarness([], {
      currentEncoder: () => VAAPI,
      createReadinessInspector: undefined,
    });
    const session = harness.packager.start(
      initialItem({ mediaOffsetMs: 60_000 }),
      DEFAULT_BROADCAST_PROFILE,
    );
    session.output.resume();
    const ready = trackSettlement(session.ready);
    const keyframe = transportPacket({ pid: 256, keyframe: true });

    for (let written = 0; written < 6; written += 1) {
      harness.timers.advanceBy(1_000);
      await write(harness.child, keyframe);
    }
    harness.timers.advanceBy(999);
    await write(harness.child, transportPacket({ pid: 256 }));
    expect(ready.settled).toBe(false);

    harness.timers.advanceBy(1);
    await write(harness.child, transportPacket({ pid: 256 }));
    expect(ready.settled).toBe(true);
    harness.timers.advanceBy(1_000);
    expect(harness.spawner.spawnCalls).toHaveLength(1);
    await stopSession(session, harness.child);
  });

  it("counts the first viewer's hold limit from the session's start, not the retry's", async () => {
    const retry = new FakeProcess();
    const harness = createPackagerHarness([retry], {
      currentEncoder: () => VAAPI,
      createReadinessInspector: undefined,
    });
    const session = harness.packager.start(
      initialItem({ mediaOffsetMs: 60_000 }),
      DEFAULT_BROADCAST_PROFILE,
    );
    session.output.resume();
    const ready = trackSettlement(session.ready);
    const keyframe = transportPacket({ pid: 256, keyframe: true });

    harness.timers.advanceBy(5_000);
    harness.timers.advanceBy(4_999);
    await write(retry, keyframe);
    expect(ready.settled).toBe(false);

    harness.timers.advanceBy(1);
    await write(retry, keyframe);
    expect(ready.settled).toBe(true);
    await stopSession(session, harness.child, retry);
  });

  it("retries a prepared process that misses its readiness timeout", async () => {
    const [second, retry] = [new FakeProcess(), new FakeProcess()];
    const { child, session, timers, started } = startOnHardware(
      [second, retry],
      { itemReadinessTimeoutMs: 25 },
    );
    await write(child, usablePacket("first"));
    const preparation = await session.prepare(nextItem);

    timers.advanceBy(25);
    expect(second.terminationSignals).toEqual(["SIGKILL"]);
    expect(started()).toEqual(["h264_vaapi", "h264_vaapi", "libx264"]);
    await fail(second);

    // The retry gets a full timeout of its own.
    timers.advanceBy(24);
    await write(retry, usablePacket("retry"));
    preparation.commit();
    expect(started()).toHaveLength(3);
    await stopSession(session, child, retry);
  });

  it("holds a stand-in for the commit when a prepared item's retry fails too", async () => {
    const [second, retry, card] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, logger, encoderEvidence, started } =
      startOnHardware([second, retry, card]);
    await write(child, usablePacket("first"));
    const preparation = await session.prepare(nextItem);

    await fail(second);
    await fail(retry);
    expect(started()).toEqual(["h264_vaapi", "h264_vaapi", "libx264", "card"]);

    preparation.commit();
    expect(started()).toHaveLength(4);
    expect(warnings(logger)).toEqual([RETRIED, CARDED]);
    expect(encoderEvidence.recordSoftwareRetryReady).not.toHaveBeenCalled();
    await stopSession(session, child, card);
  });

  it("airs a stand-in at once when a first item's retry fails too", async () => {
    const [retry, card] = [new FakeProcess(), new FakeProcess()];
    const { child, session, logger, started } = startOnHardware([retry, card]);

    await fail(child);
    await fail(retry);

    expect(started()).toEqual(["h264_vaapi", "libx264", "card"]);
    expect(warnings(logger)).toEqual([RETRIED, CARDED]);
    await write(card, usablePacket("card"));
    await session.ready;
    await stopSession(session, card);
  });

  it("lets the failure stand when the retry cannot be started", async () => {
    // No process is arranged for the retry or its card, so their spawns throw.
    const second = new FakeProcess();
    const { child, session, spawner, started } = startOnHardware([second]);
    await write(child, usablePacket("first"));
    const preparation = await session.prepare(nextItem);
    await fail(second);

    const card = new FakeProcess();
    spawner.enqueue(card);
    preparation.commit();

    expect(started()).toEqual([
      "h264_vaapi",
      "h264_vaapi",
      "libx264",
      "card",
      "card",
    ]);
    await stopSession(session, child, card);
  });

  it("commits a retry that is not ready yet, and airs it once it writes", async () => {
    const [second, retry, card] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, encoderEvidence, broadcast, started } =
      startOnHardware([second, retry, card]);
    await write(child, usablePacket("first"));
    const preparation = await session.prepare(nextItem);

    await fail(second);
    preparation.commit();
    expect(started()).toHaveLength(3);
    expect(encoderEvidence.recordSoftwareRetryReady).not.toHaveBeenCalled();

    await write(retry, usablePacket("retry"));
    expect(broadcast()).toContain("usable-output retry");
    expect(encoderEvidence.recordSoftwareRetryReady).toHaveBeenCalledOnce();

    // On air now, so its failure is a card and never another retry.
    await fail(retry);
    expect(started().at(-1)).toBe("card");
    await stopSession(session, child, card);
  });

  it.each([
    { firstWas: "ready", output: usablePacket("first") },
    { firstWas: "never ready", output: transportPacket() },
  ])(
    "airs a stand-in, not a retry, for a hardware failure after the commit when the first process was $firstWas",
    async ({ output }) => {
      const [second, card] = [new FakeProcess(), new FakeProcess()];
      const { child, session, logger, started } = startOnHardware([
        second,
        card,
      ]);
      await write(child, output);

      // Committed before it wrote anything, so it has not been ready itself.
      (await session.prepare(nextItem)).commit();
      await fail(second);

      expect(started()).toEqual(["h264_vaapi", "h264_vaapi", "card"]);
      expect(warnings(logger)).toEqual([CARDED]);
      void session.ready.catch(() => undefined);
      await stopSession(session, child, card);
    },
  );

  it("never retries a preparation being discarded", async () => {
    const [second, third] = [new FakeProcess(), new FakeProcess()];
    const { child, session, started } = startOnHardware([second, third]);
    await write(child, usablePacket("first"));
    const preparation = await session.prepare(nextItem);

    const discarded = preparation.discard();
    await fail(second);
    await discarded;

    expect(started()).toHaveLength(2);
    await session.prepare(nextItem);
    expect(started()).toEqual(["h264_vaapi", "h264_vaapi", "h264_vaapi"]);
    await stopSession(session, child, third);
  });

  it("stops the retry when its preparation is discarded, and counts nothing", async () => {
    const [second, retry] = [new FakeProcess(), new FakeProcess()];
    const { child, session, encoderEvidence, broadcast, started } =
      startOnHardware([second, retry]);
    await write(child, usablePacket("first"));
    const preparation = await session.prepare(nextItem);
    await fail(second);

    const discarded = preparation.discard();
    expect(retry.terminationSignals).toEqual(["SIGKILL"]);
    await write(retry, usablePacket("retry"));
    await fail(retry);
    await discarded;

    expect(started()).toHaveLength(3);
    expect(broadcast()).not.toContain("retry");
    expect(encoderEvidence.recordSoftwareRetryReady).not.toHaveBeenCalled();
    await stopSession(session, child);
  });

  it.each([
    { processes: "the hardware processes", failFirst: false },
    { processes: "their retries", failFirst: true },
  ])(
    "starts nothing once stop begins, and waits for $processes to close",
    async ({ failFirst }) => {
      const [second, retry] = [new FakeProcess(), new FakeProcess()];
      const { child, session, started } = startOnHardware([second, retry]);
      await write(child, usablePacket("first"));
      await session.prepare(nextItem);
      if (failFirst) await fail(second);
      const before = started();

      const stopped = session.stop();
      const settled = trackSettlement(stopped);
      await fail(child);
      expect(settled.settled).toBe(false);
      await fail(failFirst ? retry : second);
      await stopped;

      expect(started()).toEqual(before);
    },
  );

  it("starts no retry for a first process that fails while the session stops", async () => {
    const { child, session, started } = startOnHardware([]);
    void session.ready.catch(() => undefined);

    const stopped = session.stop();
    await fail(child);
    await stopped;

    expect(started()).toEqual(["h264_vaapi"]);
  });

  it("waits for a hung first process as well as its retry when it stops", async () => {
    const retry = new FakeProcess();
    const { child, session, timers } = startOnHardware([retry]);
    void session.ready.catch(() => undefined);
    timers.advanceBy(5_000);

    const stopped = session.stop();
    const settled = trackSettlement(stopped);
    await fail(retry);
    expect(settled.settled).toBe(false);
    await fail(child);
    await stopped;
  });

  it("starts no retry for a prepared process its failing session stops", async () => {
    const [second, card] = [new FakeProcess(), new FakeProcess()];
    const { child, session, started } = startOnHardware([second, card]);
    await write(child, usablePacket("first"));
    await session.prepare(nextItem);

    await fail(child);
    await fail(card);
    await fail(second);

    await expect(session.completion).rejects.toThrow();
    expect(started()).toEqual(["h264_vaapi", "h264_vaapi", "card"]);
  });
});

describe("evidence against the encoder", () => {
  /** Runs sessions against the server-wide state a check left on VAAPI. */
  const arrangeServer = async () => {
    const state = new EncoderState({
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      detect: async () => ({
        encoder: VAAPI.hardware,
        maxCeiling: 1440,
        candidates: [],
      }),
    });
    await state.check();
    const sessions: [SignalSession, FakeProcess][] = [];
    const tune = (...later: FakeProcess[]) => {
      const started = startOnHardware(later, {
        encoderEvidence: state,
        currentEncoder: () => {
          const { active, maxCeiling } = state.status();
          return active === null
            ? { hardware: null, because: "disabled_after_failure" }
            : { hardware: active, maxCeiling };
        },
      });
      sessions.push([started.session, later.at(-1) ?? started.child]);
      return started;
    };
    return {
      state,
      tune,
      /** A channel whose item only software can encode. */
      async tuneNeedingRetry() {
        const retry = new FakeProcess();
        const { child } = tune(retry);
        await fail(child);
        await write(retry, "usable-output");
      },
      async stopAll() {
        for (const [session, process] of sessions) {
          await stopSession(session, process);
        }
      },
    };
  };

  it("turns hardware off for every channel after three retries in a row", async () => {
    const { state, tune, tuneNeedingRetry, stopAll } = await arrangeServer();

    await tuneNeedingRetry();
    await tuneNeedingRetry();
    expect(state.status().disabledAfterFailure).toBe(false);
    await tuneNeedingRetry();

    expect(state.status().disabledAfterFailure).toBe(true);
    const later = tune();
    expect(later.started()).toEqual(["libx264"]);
    await stopAll();
  });

  it("starts counting again once a hardware process becomes ready", async () => {
    const { state, tune, tuneNeedingRetry, stopAll } = await arrangeServer();

    await tuneNeedingRetry();
    await tuneNeedingRetry();
    const healthy = tune();
    await write(healthy.child, "usable-output");
    await tuneNeedingRetry();
    await tuneNeedingRetry();

    expect(state.status().disabledAfterFailure).toBe(false);
    await stopAll();
  });

  it("never counts a file that software cannot encode either, nor the card covering it", async () => {
    const { state, tune, stopAll } = await arrangeServer();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const [retry, card] = [new FakeProcess(), new FakeProcess()];
      const { child } = tune(retry, card);
      await fail(child);
      await fail(retry);
      await write(card, "usable-output");
    }

    expect(state.status().disabledAfterFailure).toBe(false);
    await stopAll();
  });

  it("counts only a retry that sends a picture, never one that sends silence for a cut-off file", async () => {
    const [second, silentRetry, card, third, retry] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, encoderEvidence, started } = startOnHardware(
      [second, silentRetry, card, third, retry],
      // The real rule: any three packets are usable.
      { createReadinessInspector: undefined },
    );
    const sound = transportPacket({ pid: 257, pesStart: true });
    const silence = Buffer.concat([sound, sound, sound]);
    await write(child, silence);

    const cutOff = await session.prepare(nextItem);
    await fail(second);
    await write(silentRetry, silence);
    await fail(silentRetry);
    expect(started().at(-1)).toBe("card");
    expect(encoderEvidence.recordSoftwareRetryReady).not.toHaveBeenCalled();
    cutOff.commit();

    await session.prepare(nextItem);
    await fail(third);
    await write(
      retry,
      Buffer.concat([
        silence,
        transportPacket({ pid: VIDEO_PID, keyframe: true }),
      ]),
    );
    expect(encoderEvidence.recordSoftwareRetryReady).toHaveBeenCalledOnce();
    await stopSession(session, child, card, retry);
  });

  it("does not take a card's readiness for hardware's", async () => {
    const card = new FakeProcess();
    const { child, session, encoderEvidence } = startOnHardware([card]);
    await write(child, "usable-output");
    expect(encoderEvidence.recordHardwareReady).toHaveBeenCalledOnce();

    // The card carries the hardware plan of the item it replaces.
    await fail(child);
    await write(card, "usable-output");

    expect(encoderEvidence.recordHardwareReady).toHaveBeenCalledOnce();
    await stopSession(session, card);
  });
});
