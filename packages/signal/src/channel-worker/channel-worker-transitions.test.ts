import { describe, expect, it, vi } from "vitest";

import { SignalError } from "../errors.js";
import { DEFAULT_BROADCAST_PROFILE } from "../krazi-morph/contracts.js";
import type {
  CurrentPlayoutResult,
  FollowingPlayoutResult,
  SelectedPlayoutItem,
} from "../playout/contracts.js";
import { signalItemLabel } from "../testing/signal-item-label.js";
import { Deferred } from "../runtime/deferred.js";
import { FakeClock } from "../testing/fake-clock.js";
import { FakePlayoutProvider } from "../testing/fake-playout-provider.js";
import {
  FakeSignalPackager,
  type FakeSignalSession,
} from "../testing/fake-signal-packager.js";
import { InMemoryTransitionCoordinator } from "../testing/in-memory-transition-coordinator.js";
import type { TimerScheduler } from "../runtime/clock.js";
import { ChannelWorker, type ChannelWorkerOptions } from "./channel-worker.js";
import type { TransitionCoordinator } from "./contracts.js";
import { expectSignalError } from "../testing/expect-signal-error.js";
import { settlePromises } from "../testing/settle-promises.js";
import {
  selectedProgram,
  type SelectedProgram,
} from "../testing/selected-program.js";

const CHANNEL = "channel-1";
const PREPARE_LEAD_MS = 2_000;

/** One ten-second scheduled entry whose media starts at its own beginning. */
const entry = (
  scheduleEntryId: string,
  startsAt: number,
  overrides: Partial<SelectedProgram> = {},
): SelectedProgram =>
  selectedProgram({
    channelId: CHANNEL,
    scheduleEntryId,
    mediaItemId: `media-${scheduleEntryId}`,
    mediaPath: `C:/media/${scheduleEntryId}.mkv`,
    title: scheduleEntryId,
    startsAt,
    ...overrides,
  });

const current = (
  item: SelectedProgram,
  evaluatedAt: number,
): CurrentPlayoutResult => ({
  status: "current",
  broadcastProfile: DEFAULT_BROADCAST_PROFILE,
  channelId: CHANNEL,
  scheduleRevision: item.scheduleRevision,
  evaluatedAt,
  mediaOffsetMs: item.startOffsetMs + evaluatedAt - item.startsAt,
  item,
});

const following = (
  ...items: SelectedPlayoutItem[]
): FollowingPlayoutResult => ({
  status: "selected",
  channelId: CHANNEL,
  scheduleRevision: items[0]?.scheduleRevision ?? 7,
  items,
});

/** Advances wall time and lets the worker react before asserting. */
const advanceTo = async (clock: FakeClock, atMs: number): Promise<void> => {
  clock.advanceTo(atMs);
  await settlePromises(5);
};

type Harness = {
  clock: FakeClock;
  provider: FakePlayoutProvider;
  packager: FakeSignalPackager;
  coordinator: InMemoryTransitionCoordinator;
};

/** Arranges a channel airing entry-1 from 0 to 10s, tuned in at 1s. */
const harness = (): Harness => {
  const clock = new FakeClock(1_000);
  const provider = new FakePlayoutProvider();
  const coordinator = new InMemoryTransitionCoordinator(clock);
  coordinator.setSchedule(CHANNEL, [
    entry("entry-1", 0),
    entry("entry-2", 10_000),
    entry("entry-3", 20_000),
  ]);
  provider.enqueueCurrent(current(entry("entry-1", 0), 1_000));
  provider.enqueueCurrent(current(entry("entry-1", 0), 1_000));
  return { clock, provider, packager: new FakeSignalPackager(), coordinator };
};

/** Starts a ready worker so tests begin at the first transition cycle. */
const startWorker = async (
  { clock, provider, packager, coordinator }: Harness,
  overrides: Partial<ChannelWorkerOptions> = {},
): Promise<{ worker: ChannelWorker; session: FakeSignalSession }> => {
  const starting = ChannelWorker.start(CHANNEL, new AbortController().signal, {
    playoutProvider: provider,
    packager,
    clock,
    timers: clock,
    transitionCoordinator: coordinator,
    prepareLeadMs: PREPARE_LEAD_MS,
    startupTimeoutMs: 5_000,
    recoveryTimeoutMs: 5_000,
    subscriberBufferLimitBytes: 1_024,
    retentionLimitBytes: 1_024,
    findJoinPoint: (retained: Buffer) =>
      retained.indexOf("INIT") === -1 ? undefined : retained.indexOf("INIT"),
    ...overrides,
  });
  await settlePromises(5);
  const session = packager.sessions[0];
  if (session === undefined) throw new Error("Worker did not start a session");
  session.pushOutput("INIT-output");
  session.resolveReady();
  return { worker: await starting, session };
};

const committedEntries = (session: FakeSignalSession): string[] =>
  session.committedItems.map(signalItemLabel);

/** A dependency call that never answers, as a stalled database or FFmpeg process. */
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** Records whether a promise has settled without consuming its outcome. */
const trackSettled = (promise: Promise<unknown>): (() => boolean) => {
  let settled = false;
  void promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  return () => settled;
};

/** Boundary of entry-1 plus the recovery timeout the harness configures. */
const TRANSITION_DEADLINE_MS = 15_000;

describe("ChannelWorker following-item transitions", () => {
  it("prepares the following item only once its lead time arrives", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);

    await advanceTo(setup.clock, 7_999);
    expect(setup.provider.followingCalls).toEqual([]);
    expect(session.prepareCalls).toEqual([]);

    await advanceTo(setup.clock, 8_000);
    expect(setup.provider.followingCalls).toEqual([
      {
        channelId: CHANNEL,
        after: { kind: "program", scheduleEntryId: "entry-1", position: 0 },
        count: 1,
      },
    ]);
    expect(session.prepareCalls).toEqual([
      {
        kind: "program",
        channelId: CHANNEL,
        scheduleEntryId: "entry-2",
        mediaItemId: "media-entry-2",
        mediaPath: "C:/media/entry-2.mkv",
        hasAudio: true,
        hasVideo: true,
        sourceFacts: null,
        sourceHints: null,
        canvasSource: null,
        clipLoudness: null,
        startsAt: 10_000,
        startOffsetMs: 0,
        mediaOffsetMs: 0,
        airsAt: 10_000,
        playDurationMs: 10_000,
        blackTailMs: 0,
        stopsMidMedia: false,
      },
    ]);
    expect(setup.coordinator.calls).toEqual([]);
    expect(committedEntries(session)).toEqual(["entry-1"]);

    await worker.stop();
  });

  it("commits the prepared item exactly once, never before its boundary", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);

    await advanceTo(setup.clock, 9_999);
    expect(setup.coordinator.calls).toEqual([]);
    expect(committedEntries(session)).toEqual(["entry-1"]);

    await advanceTo(setup.clock, 10_000);
    expect(setup.coordinator.calls).toEqual([
      {
        candidate: {
          channelId: CHANNEL,
          cursor: { kind: "program", scheduleEntryId: "entry-2", position: 0 },
          startsAt: 10_000,
          endsAt: 20_000,
          content: { mediaItemId: "media-entry-2", startOffsetMs: 0 },
        },
        atMs: 10_000,
      },
    ]);
    expect(committedEntries(session)).toEqual(["entry-1", "entry-2"]);

    await worker.stop();
  });

  it("repeats transitions with one following lookup and one preparation per boundary", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    setup.provider.enqueueFollowing(following(entry("entry-3", 20_000)));
    const { worker, session } = await startWorker(setup);

    await advanceTo(setup.clock, 10_000);
    await advanceTo(setup.clock, 17_999);
    expect(session.prepareCalls).toHaveLength(1);
    await advanceTo(setup.clock, 20_000);

    expect(setup.provider.followingCalls.map((call) => call.after)).toEqual([
      { kind: "program", scheduleEntryId: "entry-1", position: 0 },
      { kind: "program", scheduleEntryId: "entry-2", position: 0 },
    ]);
    expect(committedEntries(session)).toEqual([
      "entry-1",
      "entry-2",
      "entry-3",
    ]);
    expect(session.discardedItems).toEqual([]);

    await worker.stop();
    expect(setup.clock.pendingTimerCount).toBe(0);
  });

  it("discards a stale preparation and commits freshly selected current playout", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_000);

    const regenerated = entry("entry-2b", 10_000, { scheduleRevision: 8 });
    setup.coordinator.setSchedule(CHANNEL, [entry("entry-1", 0), regenerated]);
    setup.provider.enqueueCurrent(current(regenerated, 10_000));
    await advanceTo(setup.clock, 10_000);

    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
    expect(setup.provider.currentCalls.at(-1)).toEqual({
      channelId: CHANNEL,
      atMs: 10_000,
    });
    expect(session.prepareCalls.at(-1)).toMatchObject({
      scheduleEntryId: "entry-2b",
      startOffsetMs: 0,
      mediaOffsetMs: 0,
      playDurationMs: 10_000,
    });
    expect(committedEntries(session)).toEqual(["entry-1", "entry-2b"]);

    await worker.stop();
  });

  it.each([
    [
      "a stale entry",
      {
        status: "stale_entry",
        channelId: CHANNEL,
        scheduleRevision: 8,
        items: [],
      } satisfies FollowingPlayoutResult,
    ],
    ["an empty selection", following()],
    [
      "a cross-channel item",
      following(entry("entry-2", 10_000, { channelId: "channel-2" })),
    ],
    [
      "a cross-channel result",
      { ...following(entry("entry-2", 10_000)), channelId: "channel-2" },
    ],
    ["a non-contiguous item", following(entry("entry-2", 10_500))],
  ])(
    "treats %s as stale selection and resolves fresh playout at the boundary",
    async (_label, result) => {
      const setup = harness();
      setup.provider.enqueueFollowing(result);
      setup.provider.enqueueCurrent(current(entry("entry-2", 10_000), 10_000));
      const { worker, session } = await startWorker(setup);

      await advanceTo(setup.clock, 9_999);
      expect(session.prepareCalls).toEqual([]);
      expect(setup.provider.currentCalls).toHaveLength(2);

      await advanceTo(setup.clock, 10_000);
      expect(committedEntries(session)).toEqual(["entry-1", "entry-2"]);

      await worker.stop();
    },
  );

  it("stop discards an unused preparation and cancels the pending boundary", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_000);

    await worker.stop();
    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
    expect(setup.clock.pendingTimerCount).toBe(0);

    await advanceTo(setup.clock, 10_000);
    expect(setup.coordinator.calls).toEqual([]);
    await expect(worker.completion).resolves.toBeUndefined();
  });

  it("refuses a commit callback that arrives after stop", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const pending = new Deferred<void>();
    let commit: (() => void) | undefined;
    const coordinator: TransitionCoordinator = {
      async commitPreparedTransition(_candidate, callback) {
        commit = callback;
        await pending.promise;
        callback();
        return "committed";
      },
    };
    const { worker, session } = await startWorker(setup, {
      transitionCoordinator: coordinator,
    });
    await advanceTo(setup.clock, 10_000);
    expect(commit).toBeDefined();

    const stopping = worker.stop();
    pending.resolve();
    await stopping;
    await settlePromises(5);

    expect(() => commit?.()).toThrow();
    expect(committedEntries(session)).toEqual(["entry-1"]);
    await expect(worker.completion).resolves.toBeUndefined();
  });

  it("fails the worker instead of extending the item when commit fails", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const failure = new Error("database is locked");
    const coordinator: TransitionCoordinator = {
      async commitPreparedTransition() {
        throw failure;
      },
    };
    const { worker, session } = await startWorker(setup, {
      transitionCoordinator: coordinator,
    });
    await advanceTo(setup.clock, 10_000);

    const error = await expectSignalError(
      worker.completion,
      "transition_failed",
    );
    expect(error.cause).toBe(failure);
    expect(session.stopCalls).toBe(1);
    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
    expect(committedEntries(session)).toEqual(["entry-1"]);
  });

  it("fails the worker when following preparation fails", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    session.failNextPrepare(new Error("FFmpeg process unavailable"));

    await advanceTo(setup.clock, 8_000);

    await expectSignalError(worker.completion, "packaging_failed");
    expect(session.stopCalls).toBe(1);
    expect(setup.clock.pendingTimerCount).toBe(0);
  });

  it("fails the worker when fresh selection has no current playout", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following());
    setup.provider.enqueueCurrent({
      status: "no_current",
      channelId: CHANNEL,
      scheduleRevision: 8,
      evaluatedAt: 10_000,
      reason: "schedule_gap",
    });
    const { worker, session } = await startWorker(setup);

    await advanceTo(setup.clock, 10_000);

    await expectSignalError(worker.completion, "no_current_playout");
    expect(session.stopCalls).toBe(1);
  });

  it("gives up after repeated stale recovery attempts", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following());
    setup.coordinator.setSchedule(CHANNEL, []);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      setup.provider.enqueueCurrent(current(entry("entry-2", 10_000), 10_000));
    }
    const { worker, session } = await startWorker(setup);

    await advanceTo(setup.clock, 10_000);

    const error = await expectSignalError(
      worker.completion,
      "transition_failed",
    );
    expect(error.details).toMatchObject({
      reason: "recovery_attempts_exhausted",
    });
    expect(setup.coordinator.calls).toHaveLength(3);
    expect(session.discardedItems).toHaveLength(3);
    expect(session.stopCalls).toBe(1);
  });

  it("gives up when stale recovery outlasts the startup timeout", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following());
    setup.provider.enqueueCurrent(current(entry("entry-2", 10_000), 10_000));
    const coordinator: TransitionCoordinator = {
      async commitPreparedTransition() {
        setup.clock.advanceBy(5_000);
        return "stale";
      },
    };
    const { worker, session } = await startWorker(setup, {
      transitionCoordinator: coordinator,
    });

    await advanceTo(setup.clock, 10_000);

    const error = await expectSignalError(
      worker.completion,
      "transition_failed",
    );
    expect(error.details).toMatchObject({ reason: "deadline_exceeded" });
    expect(setup.provider.currentCalls).toHaveLength(3);
    expect(session.stopCalls).toBe(1);
  });

  it("stops transitioning once the session ends on its own", async () => {
    const setup = harness();
    const { worker, session } = await startWorker(setup);
    const failure = new SignalError("packaging_failed", "FFmpeg exited");

    session.rejectReady(failure);
    await expect(worker.completion).rejects.toBe(failure);
    await advanceTo(setup.clock, 10_000);

    expect(setup.provider.followingCalls).toEqual([]);
    expect(setup.clock.pendingTimerCount).toBe(0);
  });

  it("keeps waiting when a real timer fires before the boundary", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const earlyTimers: TimerScheduler = {
      setTimeout: (callback, delayMs) =>
        setup.clock.setTimeout(callback, Math.max(1, delayMs - 1)),
    };
    const { worker, session } = await startWorker(setup, {
      timers: earlyTimers,
    });

    await advanceTo(setup.clock, 7_999);
    expect(setup.provider.followingCalls).toEqual([]);
    await advanceTo(setup.clock, 9_999);
    expect(setup.coordinator.calls).toEqual([]);

    await advanceTo(setup.clock, 10_000);
    expect(committedEntries(session)).toEqual(["entry-1", "entry-2"]);

    await worker.stop();
  });

  it.each([
    ["end", "entry-2", { endsAt: 15_000 }],
    ["entry", "entry-2b", {}],
  ])(
    "discards a preparation made stale by its %s alone",
    async (_label, nextEntryId, changed) => {
      const setup = harness();
      setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
      const fresh = entry(nextEntryId, 10_000, changed);
      setup.coordinator.setSchedule(CHANNEL, [entry("entry-1", 0), fresh]);
      setup.provider.enqueueCurrent(current(fresh, 10_000));
      const { worker, session } = await startWorker(setup);

      await advanceTo(setup.clock, 10_000);

      expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
      expect(committedEntries(session)).toEqual(["entry-1", nextEntryId]);

      await worker.stop();
    },
  );

  it("commits the item it prepared however often the schedule changed around it", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_000);

    setup.coordinator.setSchedule(CHANNEL, [
      entry("entry-1", 0, { scheduleRevision: 9 }),
      entry("entry-2", 10_000, { scheduleRevision: 9 }),
      entry("entry-3b", 20_000, { scheduleRevision: 9 }),
    ]);
    await advanceTo(setup.clock, 10_000);

    expect(session.prepareCalls.map(signalItemLabel)).toEqual(["entry-2"]);
    expect(session.discardedItems).toEqual([]);
    expect(committedEntries(session)).toEqual(["entry-1", "entry-2"]);

    await worker.stop();
  });

  it("stop settles once the session ends an in-flight preparation, not at the deadline", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    session.pauseNextPrepare();
    await advanceTo(setup.clock, 8_000);
    expect(session.prepareCalls).toHaveLength(1);

    await worker.stop();

    expect(setup.clock.now()).toBe(8_000);
    expect(session.hasOutstandingPreparation).toBe(false);
    expect(session.unreleasedAtStop).toBe(0);
    expect(committedEntries(session)).toEqual(["entry-1"]);
    await expect(worker.completion).resolves.toBeUndefined();
    expect(setup.clock.pendingTimerCount).toBe(0);
  });

  it("discards a held preparation when the session ends on its own", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_000);
    const failure = new SignalError("packaging_failed", "FFmpeg exited");

    session.rejectReady(failure);
    await expect(worker.completion).rejects.toBe(failure);
    await settlePromises(5);

    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
    expect(setup.clock.pendingTimerCount).toBe(0);
  });

  it("fails the worker when a coordinator reports a commit it never made", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const coordinator: TransitionCoordinator = {
      async commitPreparedTransition() {
        return "committed";
      },
    };
    const { worker, session } = await startWorker(setup, {
      transitionCoordinator: coordinator,
    });

    await advanceTo(setup.clock, 10_000);

    await expectSignalError(worker.completion, "transition_failed");
    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
    expect(session.stopCalls).toBe(1);
  });
  it("stop resolves once the loop's own retry discards a preparation halt failed to release", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_000);
    session.failDiscards(new Error("discard failed once"));

    await expect(worker.stop()).resolves.toBeUndefined();
    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
  });

  it("rejects a stop whose session cleanup fails and succeeds on retry", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_000);
    const failure = new Error("discard failed");
    session.failDiscards(failure, failure);

    await expect(worker.stop()).rejects.toBe(failure);
    await expect(worker.stop()).resolves.toBeUndefined();
    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
  });

  it("stops the session without waiting for a slow discard", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_000);
    const gate = session.pauseNextDiscard();

    const stopping = worker.stop();
    expect(session.stopCalls).toBe(1);

    gate.resolve();
    await stopping;
    expect(session.discardedItems).toHaveLength(1);
  });

  it("shares an in-flight stale discard with a stop that lands during it", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    setup.coordinator.setSchedule(CHANNEL, [entry("entry-1", 0)]);
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_000);
    const gate = session.pauseNextDiscard();

    await advanceTo(setup.clock, 10_000);
    expect(setup.coordinator.calls).toHaveLength(1);
    const stopping = worker.stop();
    gate.resolve();
    await stopping;

    expect(session.discardedItems).toHaveLength(1);
    expect(setup.provider.currentCalls).toHaveLength(2);
  });

  it.each([
    ["following", false],
    ["current", true],
  ])(
    "fails the worker with the cause when the %s lookup rejects",
    async (_label, followingSucceeds) => {
      const setup = harness();
      if (followingSucceeds) setup.provider.enqueueFollowing(following());
      const { worker } = await startWorker(setup);

      await advanceTo(setup.clock, 10_000);

      const error = await expectSignalError(
        worker.completion,
        "transition_failed",
      );
      expect(error.cause).toBeInstanceOf(Error);
    },
  );

  it("halts transitions when the session ends cleanly on its own", async () => {
    const setup = harness();
    const { worker, session } = await startWorker(setup);

    await session.stop();
    await expect(worker.completion).resolves.toBeUndefined();
    await advanceTo(setup.clock, 10_000);

    expect(setup.provider.followingCalls).toEqual([]);
    expect(setup.clock.pendingTimerCount).toBe(0);
  });
  it("commits recovery at once even when the provider clock runs ahead", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following());
    setup.provider.enqueueCurrent(current(entry("entry-2", 10_000), 12_000));
    const { worker, session } = await startWorker(setup);

    await advanceTo(setup.clock, 10_000);

    expect(committedEntries(session)).toEqual(["entry-1", "entry-2"]);
    await worker.stop();
  });

  it.each([
    ["following", false],
    ["current", true],
  ])(
    "fails the worker at its transition deadline when the %s lookup never answers",
    async (label, followingSucceeds) => {
      const setup = harness();
      if (followingSucceeds) setup.provider.enqueueFollowing(following());
      const { worker, session } = await startWorker(setup);
      const lookup = label === "following" ? "getFollowing" : "getCurrent";
      vi.spyOn(setup.provider, lookup).mockImplementation(never);
      const settled = trackSettled(worker.completion);

      await advanceTo(setup.clock, 8_000);
      await advanceTo(setup.clock, 10_000);
      await advanceTo(setup.clock, TRANSITION_DEADLINE_MS - 1);
      expect(settled()).toBe(false);

      await advanceTo(setup.clock, TRANSITION_DEADLINE_MS);
      const error = await expectSignalError(
        worker.completion,
        "transition_failed",
      );
      expect(error.details).toMatchObject({ reason: "deadline_exceeded" });
      expect(session.stopCalls).toBe(1);
      expect(setup.clock.pendingTimerCount).toBe(0);
    },
  );

  it("fails the worker when preparation outlasts its deadline and leaves no preparation behind", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    const gate = session.pauseNextPrepare();
    await advanceTo(setup.clock, 8_000);
    expect(session.prepareCalls).toHaveLength(1);

    await advanceTo(setup.clock, TRANSITION_DEADLINE_MS);
    const error = await expectSignalError(
      worker.completion,
      "transition_failed",
    );
    expect(error.details).toMatchObject({
      reason: "deadline_exceeded",
      step: "prepare",
    });
    expect(session.isStopped).toBe(true);

    gate.resolve();
    await settlePromises(5);
    expect(session.hasOutstandingPreparation).toBe(false);
    expect(committedEntries(session)).toEqual(["entry-1"]);
    expect(setup.clock.pendingTimerCount).toBe(0);
  });

  it("fails the worker when the coordinator never answers and refuses its late commit", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    let commit: (() => void) | undefined;
    const coordinator: TransitionCoordinator = {
      commitPreparedTransition(_candidate, callback) {
        commit = callback;
        return never();
      },
    };
    const { worker, session } = await startWorker(setup, {
      transitionCoordinator: coordinator,
    });
    await advanceTo(setup.clock, 8_000);
    await advanceTo(setup.clock, 10_000);
    expect(commit).toBeDefined();

    await advanceTo(setup.clock, TRANSITION_DEADLINE_MS);
    await expectSignalError(worker.completion, "transition_failed");

    expect(() => commit?.()).toThrow();
    expect(committedEntries(session)).toEqual(["entry-1"]);
    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
    expect(setup.clock.pendingTimerCount).toBe(0);
  });

  it("fails the worker when a stale discard stalls, then lets session stop release it", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    setup.coordinator.setSchedule(CHANNEL, [entry("entry-1", 0)]);
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_000);
    session.pauseNextDiscard();
    await advanceTo(setup.clock, 10_000);
    expect(setup.coordinator.calls).toHaveLength(1);
    const settled = trackSettled(worker.completion);

    await advanceTo(setup.clock, TRANSITION_DEADLINE_MS - 1);
    expect(settled()).toBe(false);
    await advanceTo(setup.clock, TRANSITION_DEADLINE_MS);
    const error = await expectSignalError(
      worker.completion,
      "transition_failed",
    );
    expect(error.details).toMatchObject({ step: "discard" });

    await expect(worker.stop()).resolves.toBeUndefined();
    expect(session.isStopped).toBe(true);
    expect(session.hasOutstandingPreparation).toBe(false);
    expect(setup.clock.pendingTimerCount).toBe(0);
  });

  it("refuses a commit callback that races the deadline before the worker halts", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const gate = new Deferred<void>();
    let refusal: unknown;
    const coordinator: TransitionCoordinator = {
      async commitPreparedTransition(_candidate, callback) {
        await gate.promise;
        try {
          callback();
        } catch (error) {
          refusal = error;
          throw error;
        }
        return "committed";
      },
    };
    const { worker, session } = await startWorker(setup, {
      transitionCoordinator: coordinator,
    });
    await advanceTo(setup.clock, 8_000);
    await advanceTo(setup.clock, 10_000);

    setup.clock.advanceTo(TRANSITION_DEADLINE_MS);
    gate.resolve();
    await settlePromises(5);

    expect(refusal).toMatchObject({
      code: "transition_failed",
      details: { reason: "deadline_exceeded", step: "commit" },
    });
    expect(committedEntries(session)).toEqual(["entry-1"]);
    await expectSignalError(worker.completion, "transition_failed");
  });

  it("bounds a stale discard by the transition deadline, not by when it started", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const coordinator: TransitionCoordinator = {
      async commitPreparedTransition() {
        setup.clock.advanceBy(2_000);
        return "stale";
      },
    };
    const { worker, session } = await startWorker(setup, {
      transitionCoordinator: coordinator,
    });
    await advanceTo(setup.clock, 8_000);
    session.pauseNextDiscard();
    await advanceTo(setup.clock, 10_000);
    const settled = trackSettled(worker.completion);

    await advanceTo(setup.clock, TRANSITION_DEADLINE_MS);
    expect(settled()).toBe(true);
    await expectSignalError(worker.completion, "transition_failed");
  });

  it("stops without waiting for a lookup that never answers", async () => {
    const setup = harness();
    const { worker } = await startWorker(setup);
    vi.spyOn(setup.provider, "getFollowing").mockImplementation(never);
    await advanceTo(setup.clock, 8_000);
    expect(setup.provider.getFollowing).toHaveBeenCalledOnce();

    await expect(worker.stop()).resolves.toBeUndefined();
    await expect(worker.completion).resolves.toBeUndefined();
    expect(setup.clock.pendingTimerCount).toBe(0);
  });
});

describe("ChannelWorker following an entry with breaks", () => {
  const show = (position: number, overrides: Partial<SelectedProgram>) =>
    entry("show", 0, { position, durationMs: 20_000, ...overrides });
  const clip = (
    position: number,
    mediaItemId: string,
    startsAt: number,
    endsAt: number,
  ) =>
    entry("show", startsAt, {
      position,
      mediaItemId,
      endsAt,
      durationMs: endsAt - startsAt,
      clip: {
        kind: "commercial",
        canvasSource: { sourceFacts: null, sourceHints: null },
        programLoudnessLufs: null,
      },
    });
  const next = entry("next", 35_000);
  // Two clips ten seconds into a 20-second show, one after it, then the next
  // entry.
  const SHOW: readonly SelectedProgram[] = [
    show(0, { mediaItemId: "show" }),
    clip(1, "ad-1", 10_000, 13_000),
    clip(2, "ad-2", 13_000, 20_000),
    show(3, {
      mediaItemId: "show",
      startsAt: 20_000,
      endsAt: 30_000,
      startOffsetMs: 10_000,
    }),
    clip(4, "ad-3", 30_000, 35_000),
  ];

  /** Publishes the items to both ports, as one schedule snapshot would be. */
  const publish = (setup: Harness, items: readonly SelectedProgram[]): void => {
    setup.provider.setTimeline(items);
    setup.coordinator.setSchedule(CHANNEL, items);
  };

  /** Starts a worker one second into the show, asking only the timeline. */
  const startShow = async () => {
    const clock = new FakeClock(1_000);
    const setup: Harness = {
      clock,
      provider: new FakePlayoutProvider(),
      packager: new FakeSignalPackager(),
      coordinator: new InMemoryTransitionCoordinator(clock),
    };
    publish(setup, [...SHOW, next]);
    return { setup, ...(await startWorker(setup)) };
  };

  /** What aired: each item's file, from where in it, and for how long. */
  const aired = (session: FakeSignalSession) =>
    session.committedItems.map((item) =>
      item.kind === "program"
        ? [item.mediaItemId, item.mediaOffsetMs, item.playDurationMs]
        : item.kind,
    );

  it("airs every segment and clip once, in order, and goes on into the next entry", async () => {
    const { setup, worker, session } = await startShow();

    // Stops at each prepare lead and boundary, as a running clock passes them.
    for (let atMs = 2_000; atMs <= 35_000; atMs += 1_000) {
      await advanceTo(setup.clock, atMs);
    }

    expect(aired(session)).toEqual([
      ["show", 1_000, 9_000],
      ["ad-1", 0, 3_000],
      ["ad-2", 0, 7_000],
      ["show", 10_000, 10_000],
      ["ad-3", 0, 5_000],
      ["media-next", 0, 10_000],
    ]);
    expect(setup.coordinator.calls.map(({ atMs }) => atMs)).toEqual([
      10_000, 13_000, 20_000, 30_000, 35_000,
    ]);
    expect(session.discardedItems).toEqual([]);
    expect(setup.packager.sessions).toHaveLength(1);

    await worker.stop();
  });

  it("keeps a prepared program whose entry kept its ID and changed only its clips, then airs the new clips", async () => {
    const { setup, worker, session } = await startShow();
    const segment = { ...next, endsAt: 40_000 };
    const nextWith = (adId: string) => [
      ...SHOW,
      segment,
      { ...clip(1, adId, 40_000, 45_000), scheduleEntryId: "next" },
    ];
    publish(setup, nextWith("old-ad"));
    await advanceTo(setup.clock, 10_000);
    await advanceTo(setup.clock, 13_000);
    await advanceTo(setup.clock, 20_000);
    await advanceTo(setup.clock, 30_000);
    await advanceTo(setup.clock, 33_000);
    expect(session.prepareCalls.at(-1)).toMatchObject({
      scheduleEntryId: "next",
    });

    publish(setup, nextWith("new-ad"));
    worker.scheduleChanged();
    await advanceTo(setup.clock, 35_000);
    await advanceTo(setup.clock, 40_000);

    expect(session.discardedItems).toEqual([]);
    expect(aired(session).slice(-2)).toEqual([
      ["media-next", 0, 5_000],
      ["new-ad", 0, 5_000],
    ]);

    await worker.stop();
  });

  it("prepares again when the entry kept its ID and its first break moved", async () => {
    const { setup, worker, session } = await startShow();
    await advanceTo(setup.clock, 10_000);
    await advanceTo(setup.clock, 13_000);
    await advanceTo(setup.clock, 20_000);
    await advanceTo(setup.clock, 30_000);
    await advanceTo(setup.clock, 33_000);

    const moved = { ...next, endsAt: 41_000 };
    publish(setup, [
      ...SHOW,
      moved,
      { ...clip(1, "ad-4", 41_000, 45_000), scheduleEntryId: "next" },
    ]);
    worker.scheduleChanged();
    await advanceTo(setup.clock, 35_000);
    await advanceTo(setup.clock, 41_000);

    expect(session.discardedItems.map(signalItemLabel)).toEqual(["next"]);
    expect(aired(session).slice(-2)).toEqual([
      ["media-next", 0, 6_000],
      ["ad-4", 0, 4_000],
    ]);

    await worker.stop();
  });

  it("joins what airs now when its position in the entry names another clip", async () => {
    const { setup, worker, session } = await startShow();
    await advanceTo(setup.clock, 10_000);
    await advanceTo(setup.clock, 11_000);

    // The same entry, position, start, and end, with another file.
    const [opening, , ...rest] = SHOW as [
      SelectedProgram,
      ...SelectedProgram[],
    ];
    publish(setup, [
      opening,
      clip(1, "other-ad", 10_000, 13_000),
      ...rest,
      next,
    ]);
    worker.scheduleChanged();
    await settlePromises(5);

    expect(aired(session)).toEqual([
      ["show", 1_000, 9_000],
      ["ad-1", 0, 3_000],
      ["other-ad", 1_000, 2_000],
    ]);

    await worker.stop();
  });

  it("ends the clip airing at a cut and drops the rest of the break", async () => {
    const { setup, worker, session } = await startShow();
    await advanceTo(setup.clock, 10_000);
    await advanceTo(setup.clock, 13_000);
    await advanceTo(setup.clock, 14_000);

    const [opening, first, second] = SHOW as [
      SelectedProgram,
      SelectedProgram,
      SelectedProgram,
    ];
    publish(setup, [
      opening,
      first,
      { ...second, endsAt: 16_000 },
      entry("special", 16_000),
    ]);
    worker.scheduleChanged();
    await advanceTo(setup.clock, 16_000);

    expect(aired(session).slice(1)).toEqual([
      ["ad-1", 0, 3_000],
      ["ad-2", 0, 7_000],
      ["media-special", 0, 10_000],
    ]);

    await worker.stop();
  });
});

describe("ChannelWorker planned off-air time", () => {
  const MESSAGE = "Programming resumes at 8:00 PM";

  /**
   * Planned off-air time from `startsAt` until programming resumes at `endsAt`.
   */
  const offAir = (
    startsAt: number,
    endsAt: number,
  ): Extract<SelectedPlayoutItem, { kind: "off_air" }> => ({
    kind: "off_air",
    channelId: CHANNEL,
    scheduleRevision: 7,
    startsAt,
    endsAt,
    message: MESSAGE,
  });

  it("transmits a program, its off-air interval, and the reserved program on one session", async () => {
    const setup = harness();
    setup.coordinator.setSchedule(CHANNEL, [
      entry("entry-1", 0),
      offAir(10_000, 15_000),
      entry("reserved", 15_000),
    ]);
    setup.provider.enqueueFollowing(following(offAir(10_000, 15_000)));
    setup.provider.enqueueFollowing(following(entry("reserved", 15_000)));
    const { worker, session } = await startWorker(setup);

    await advanceTo(setup.clock, 10_000);
    await advanceTo(setup.clock, 15_000);

    expect(setup.packager.sessions).toHaveLength(1);
    expect(committedEntries(session)).toEqual([
      "entry-1",
      `off_air(${MESSAGE}, 5000ms)`,
      "reserved",
    ]);
    // The off-air interval is asked for by its end, the reserved program by its
    // entry.
    expect(setup.provider.followingCalls.map((call) => call.after)).toEqual([
      { kind: "program", scheduleEntryId: "entry-1", position: 0 },
      { kind: "off_air", endsAt: 15_000 },
    ]);
    expect(
      setup.coordinator.calls.map((call) => call.candidate.cursor),
    ).toEqual([
      { kind: "off_air", endsAt: 15_000 },
      { kind: "program", scheduleEntryId: "reserved", position: 0 },
    ]);

    await worker.stop();
  });

  it("starts mid-way through off-air time with only its remaining airtime, then reaches the reserved program", async () => {
    const clock = new FakeClock(12_000);
    const provider = new FakePlayoutProvider();
    const coordinator = new InMemoryTransitionCoordinator(clock);
    coordinator.setSchedule(CHANNEL, [
      offAir(10_000, 15_000),
      entry("reserved", 15_000),
    ]);
    const tunedDuringOffAir: CurrentPlayoutResult = {
      status: "current",
      broadcastProfile: DEFAULT_BROADCAST_PROFILE,
      channelId: CHANNEL,
      scheduleRevision: 7,
      evaluatedAt: 12_000,
      mediaOffsetMs: 2_000,
      item: offAir(10_000, 15_000),
    };
    provider.enqueueCurrent(tunedDuringOffAir);
    provider.enqueueCurrent(tunedDuringOffAir);
    provider.enqueueFollowing(following(entry("reserved", 15_000)));
    const setup = {
      clock,
      provider,
      packager: new FakeSignalPackager(),
      coordinator,
    };
    const { worker, session } = await startWorker(setup);

    expect(session.committedItems[0]).toEqual({
      kind: "off_air",
      channelId: CHANNEL,
      message: MESSAGE,
      startsAt: 10_000,
      airtimeMs: 3_000,
    });
    await advanceTo(clock, 15_000);
    expect(committedEntries(session)).toEqual([
      `off_air(${MESSAGE}, 3000ms)`,
      "reserved",
    ]);

    await worker.stop();
  });

  it("discards an off-air preparation an edit made stale and recovers what airs now", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(offAir(10_000, 15_000)));
    const { worker, session } = await startWorker(setup);
    // An edit moved the reservation: no off-air interval ends at 15s any more.
    const shortened = { ...offAir(10_000, 12_000), scheduleRevision: 8 };
    const moved = { ...entry("reserved", 12_000), scheduleRevision: 8 };
    setup.coordinator.setSchedule(CHANNEL, [
      entry("entry-1", 0),
      shortened,
      moved,
    ]);
    setup.provider.enqueueCurrent({
      status: "current",
      broadcastProfile: DEFAULT_BROADCAST_PROFILE,
      channelId: CHANNEL,
      scheduleRevision: 8,
      evaluatedAt: 10_000,
      mediaOffsetMs: 0,
      item: shortened,
    });

    await advanceTo(setup.clock, 10_000);

    expect(session.discardedItems.map(signalItemLabel)).toEqual([
      `off_air(${MESSAGE}, 5000ms)`,
    ]);
    expect(committedEntries(session)).toEqual([
      "entry-1",
      `off_air(${MESSAGE}, 2000ms)`,
    ]);

    await worker.stop();
  });
});

describe("ChannelWorker schedule-change notices", () => {
  /** The program an interrupting reservation airs, starting at `startsAt`. */
  const special = (startsAt: number) =>
    entry("special", startsAt, { scheduleRevision: 8 });

  /** entry-1 as kraziBrain reads it after a cut at `cutAt` (ADR 0015). */
  const cutEntry = (cutAt: number) =>
    entry("entry-1", 0, { scheduleRevision: 8, endsAt: cutAt });

  /** Publishes a revision where an interrupting reservation starts at `cutAt`. */
  const cutSchedule = (setup: Harness, cutAt: number): void => {
    setup.coordinator.setSchedule(CHANNEL, [cutEntry(cutAt), special(cutAt)]);
  };

  it("crosses into the next item at an earlier end it learns of before the prepare lead", async () => {
    const setup = harness();
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 3_000);

    cutSchedule(setup, 6_000);
    setup.provider.enqueueCurrent(current(cutEntry(6_000), 3_000));
    setup.provider.enqueueFollowing(following(special(6_000)));
    worker.scheduleChanged();
    await advanceTo(setup.clock, 3_999);
    expect(session.prepareCalls).toEqual([]);

    await advanceTo(setup.clock, 4_000);
    expect(setup.provider.followingCalls.map((call) => call.after)).toEqual([
      { kind: "program", scheduleEntryId: "entry-1", position: 0 },
    ]);
    await advanceTo(setup.clock, 5_999);
    expect(committedEntries(session)).toEqual(["entry-1"]);

    await advanceTo(setup.clock, 6_000);
    expect(committedEntries(session)).toEqual(["entry-1", "special"]);
    expect(setup.coordinator.calls.map((call) => call.atMs)).toEqual([6_000]);
    expect(setup.packager.sessions).toHaveLength(1);

    await worker.stop();
  });

  it("keeps the boundary when a notice finds the airing item's end unchanged", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 3_000);

    setup.provider.enqueueCurrent(current(entry("entry-1", 0), 3_000));
    worker.scheduleChanged();
    await settlePromises(5);
    await advanceTo(setup.clock, 7_999);
    expect(setup.provider.currentCalls.at(-1)).toEqual({
      channelId: CHANNEL,
      atMs: 3_000,
    });
    expect(setup.provider.followingCalls).toEqual([]);

    await advanceTo(setup.clock, 10_000);
    expect(committedEntries(session)).toEqual(["entry-1", "entry-2"]);
    expect(session.discardedItems).toEqual([]);

    await worker.stop();
  });

  it("discards a preparation made for the old boundary and commits the special at the cut", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_500);
    expect(session.prepareCalls.map(signalItemLabel)).toEqual(["entry-2"]);

    cutSchedule(setup, 9_000);
    setup.provider.enqueueCurrent(current(cutEntry(9_000), 8_500));
    setup.provider.enqueueFollowing(following(special(9_000)));
    worker.scheduleChanged();
    await settlePromises(5);
    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);

    await advanceTo(setup.clock, 9_000);
    expect(committedEntries(session)).toEqual(["entry-1", "special"]);
    await advanceTo(setup.clock, 10_000);
    expect(committedEntries(session)).toEqual(["entry-1", "special"]);

    await worker.stop();
  });

  it("applies a notice that lands while a preparation is in flight", async () => {
    const setup = harness();
    setup.provider.enqueueFollowing(following(entry("entry-2", 10_000)));
    const { worker, session } = await startWorker(setup);
    const gate = session.pauseNextPrepare();
    await advanceTo(setup.clock, 8_000);

    cutSchedule(setup, 9_000);
    setup.provider.enqueueCurrent(current(cutEntry(9_000), 8_000));
    setup.provider.enqueueFollowing(following(special(9_000)));
    worker.scheduleChanged();
    gate.resolve(undefined);
    await settlePromises(5);
    await advanceTo(setup.clock, 9_000);

    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
    expect(committedEntries(session)).toEqual(["entry-1", "special"]);

    await worker.stop();
  });

  it("crosses at once, at the special's offset, when the cut is already past", async () => {
    const setup = harness();
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 3_500);

    // A cut "now" that the server resolved at 3s, noticed half a second later.
    cutSchedule(setup, 3_000);
    setup.provider.enqueueCurrent(current(special(3_000), 3_500));
    setup.provider.enqueueCurrent(current(special(3_000), 3_500));
    worker.scheduleChanged();
    await settlePromises(5);

    expect(session.prepareCalls.at(-1)).toMatchObject({
      scheduleEntryId: "special",
      mediaOffsetMs: 500,
      // Due when it was resolved, so it knows it started late.
      airsAt: 3_500,
      playDurationMs: 9_500,
    });
    expect(committedEntries(session)).toEqual(["entry-1", "special"]);
    expect(setup.coordinator.calls.map((call) => call.atMs)).toEqual([3_500]);
    expect(setup.provider.followingCalls).toEqual([]);

    await worker.stop();
  });

  it("rejoins a cut airing off-air interval at its offset, so its card shows the new resume time", async () => {
    const clock = new FakeClock(12_000);
    const provider = new FakePlayoutProvider();
    const coordinator = new InMemoryTransitionCoordinator(clock);
    const offAir = (
      endsAt: number,
      scheduleRevision: number,
      message: string,
    ) => ({
      kind: "off_air" as const,
      channelId: CHANNEL,
      scheduleRevision,
      startsAt: 10_000,
      endsAt,
      message,
    });
    const atOffAir = (item: ReturnType<typeof offAir>) => ({
      status: "current" as const,
      broadcastProfile: DEFAULT_BROADCAST_PROFILE,
      channelId: CHANNEL,
      scheduleRevision: item.scheduleRevision,
      evaluatedAt: 12_000,
      mediaOffsetMs: 2_000,
      item,
    });
    const before = offAir(20_000, 7, "Programming resumes at 8:00 PM");
    const cut = offAir(15_000, 8, "Programming resumes at 7:45 PM");
    provider.enqueueCurrent(atOffAir(before));
    provider.enqueueCurrent(atOffAir(before));
    const setup = {
      clock,
      provider,
      packager: new FakeSignalPackager(),
      coordinator,
    };
    const { worker, session } = await startWorker(setup);

    coordinator.setSchedule(CHANNEL, [cut, special(15_000)]);
    provider.enqueueCurrent(atOffAir(cut));
    provider.enqueueCurrent(atOffAir(cut));
    provider.enqueueFollowing(following(special(15_000)));
    worker.scheduleChanged();
    await settlePromises(5);
    await advanceTo(clock, 15_000);

    expect(committedEntries(session)).toEqual([
      "off_air(Programming resumes at 8:00 PM, 8000ms)",
      "off_air(Programming resumes at 7:45 PM, 3000ms)",
      "special",
    ]);
    expect(provider.followingCalls.map((call) => call.after)).toEqual([
      { kind: "off_air", endsAt: 15_000 },
    ]);

    await worker.stop();
  });

  it("moves the boundary back when the cut is withdrawn, without restarting the program", async () => {
    const setup = harness();
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 3_000);

    cutSchedule(setup, 6_000);
    setup.provider.enqueueCurrent(current(cutEntry(6_000), 3_000));
    worker.scheduleChanged();
    await settlePromises(5);
    // The owner deletes the special before it starts.
    setup.coordinator.setSchedule(CHANNEL, [
      entry("entry-1", 0, { scheduleRevision: 9 }),
      entry("entry-2", 10_000, { scheduleRevision: 9 }),
    ]);
    setup.provider.enqueueCurrent(
      current(entry("entry-1", 0, { scheduleRevision: 9 }), 3_500),
    );
    setup.provider.enqueueFollowing(
      following(entry("entry-2", 10_000, { scheduleRevision: 9 })),
    );
    await advanceTo(setup.clock, 3_500);
    worker.scheduleChanged();
    await settlePromises(5);

    await advanceTo(setup.clock, 9_999);
    expect(committedEntries(session)).toEqual(["entry-1"]);
    await advanceTo(setup.clock, 10_000);
    expect(committedEntries(session)).toEqual(["entry-1", "entry-2"]);
    expect(session.prepareCalls.map(signalItemLabel)).toEqual(["entry-2"]);

    await worker.stop();
  });

  it("keeps a notice that lands during the following lookup for the boundary wait", async () => {
    const setup = harness();
    const lookup = new Deferred<FollowingPlayoutResult>();
    vi.spyOn(setup.provider, "getFollowing").mockReturnValueOnce(
      lookup.promise,
    );
    const { worker, session } = await startWorker(setup);
    await advanceTo(setup.clock, 8_000);

    cutSchedule(setup, 9_000);
    setup.provider.enqueueCurrent(current(cutEntry(9_000), 8_000));
    setup.provider.enqueueFollowing(following(special(9_000)));
    worker.scheduleChanged();
    lookup.resolve(following(entry("entry-2", 10_000)));
    await settlePromises(5);
    await advanceTo(setup.clock, 9_000);

    expect(session.discardedItems.map(signalItemLabel)).toEqual(["entry-2"]);
    expect(committedEntries(session)).toEqual(["entry-1", "special"]);

    await worker.stop();
  });

  it("stops without waiting for a cut lookup that never answers", async () => {
    const setup = harness();
    const { worker } = await startWorker(setup);
    vi.spyOn(setup.provider, "getCurrent").mockReturnValueOnce(never());
    worker.scheduleChanged();
    await settlePromises(5);

    await worker.stop();
    await expect(worker.completion).resolves.toBeUndefined();
    expect(setup.clock.pendingTimerCount).toBe(0);
  });

  it("fails the worker within the recovery window when a cut lookup stalls", async () => {
    const setup = harness();
    const { worker } = await startWorker(setup);
    vi.spyOn(setup.provider, "getCurrent").mockReturnValueOnce(never());
    worker.scheduleChanged();
    await settlePromises(5);

    // From 1s, five seconds of recovery window, well before entry-1's end.
    await advanceTo(setup.clock, 6_000);
    await expectSignalError(worker.completion, "transition_failed");
  });

  it("fails the worker with the cause when a cut lookup rejects", async () => {
    const setup = harness();
    const { worker } = await startWorker(setup);
    worker.scheduleChanged();
    await settlePromises(5);

    const error = await expectSignalError(
      worker.completion,
      "transition_failed",
    );
    expect(error.cause).toBeInstanceOf(Error);
  });
});
