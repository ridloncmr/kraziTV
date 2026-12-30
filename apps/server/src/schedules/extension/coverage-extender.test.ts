import { SCHEDULE_HORIZON_MS } from "@krazitv/krazi-brain";
import { describe, expect, it, vi } from "vitest";

import { FIXTURE_TIME } from "../../testing/catalog-fixtures.js";
import { manualClock } from "../../testing/manual-clock.js";
import { ManualTimers } from "../../testing/manual-timers.js";
import { recordingLog } from "../../testing/recording-log.js";
import { createBarrier, type TestBarrier } from "../../testing/test-barrier.js";
import { CoverageExtender, EXTENSION_DELAY_MS } from "./coverage-extender.js";
import type { ScheduleService } from "../schedule-service.js";

const SECOND = 1_000;

// An extender over a schedule service that records which channels it extended.
// `during` runs inside an extension, to hold or fail it.
function setup(during: (channelId: string) => Promise<void> = async () => {}) {
  const clock = manualClock(FIXTURE_TIME);
  const timers = new ManualTimers();
  const extended: string[] = [];
  const ensureCoverage: ScheduleService["ensureCoverage"] = async (id) => {
    extended.push(id);
    await during(id);
    return {
      kind: "covered",
      scheduleRevision: 1,
      generatedThrough: clock.now() + SCHEDULE_HORIZON_MS,
    };
  };
  return {
    clock,
    timers,
    extended,
    log: recordingLog(),
    extender: new CoverageExtender({ ensureCoverage, now: clock.now }, timers),
    /** Lets `ms` pass, then runs the one timer, which was set for `ms`. */
    pass(ms: number) {
      clock.advance(ms);
      timers.fire(ms);
    },
  };
}

describe("CoverageExtender", () => {
  it("extends a channel once, a delay after its first lookup, however many follow", async () => {
    const { extender, extended, timers, clock, log, pass } = setup();
    extender.extendLater("a", log);
    clock.advance(SECOND);
    extender.extendLater("a", log);
    expect(extended).toEqual([]);
    clock.advance(-SECOND);

    pass(EXTENSION_DELAY_MS);

    await vi.waitFor(() => expect(extended).toEqual(["a"]));
    await extender.shutdown();
    expect(timers.delays).toEqual([]);
  });

  it("extends channels one after another", async () => {
    const barriers: Record<string, TestBarrier> = {
      a: createBarrier(),
      b: createBarrier(),
    };
    const { extender, extended, log, pass } = setup((id) =>
      barriers[id].wait(),
    );
    extender.extendLater("a", log);
    extender.extendLater("b", log);

    pass(EXTENSION_DELAY_MS);
    await barriers["a"].reached;
    expect(extended).toEqual(["a"]);
    barriers["a"].release();
    await barriers["b"].reached;

    expect(extended).toEqual(["a", "b"]);
    barriers["b"].release();
  });

  it("starts the delay over when postponed, even while another channel extends", async () => {
    const barrier = createBarrier();
    const { extender, extended, timers, log, pass } = setup((id) =>
      id === "a" ? barrier.wait() : Promise.resolve(),
    );
    extender.extendLater("a", log);
    extender.extendLater("b", log);
    pass(EXTENSION_DELAY_MS);
    await barrier.reached;

    extender.postpone("b");
    barrier.release();

    await vi.waitFor(() => expect(timers.delays).toEqual([EXTENSION_DELAY_MS]));
    expect(extended).toEqual(["a"]);
    pass(EXTENSION_DELAY_MS);
    await vi.waitFor(() => expect(extended).toEqual(["a", "b"]));
  });

  it("puts an extension off for a minute at most, then leaves it to the lookup", async () => {
    const { extender, extended, timers, clock, log } = setup();
    extender.extendLater("a", log);
    expect(extender.postpone("a")).toBe(true);

    // Each lookup comes before the wait is over.
    for (let lookup = 1; lookup < 6; lookup += 1) {
      clock.advance(10 * SECOND);
      expect(extender.postpone("a")).toBe(true);
    }
    clock.advance(10 * SECOND - 1);
    expect(extender.postpone("a")).toBe(true);
    clock.advance(1);
    expect(extender.postpone("a")).toBe(false);

    // Nothing waits any more, so the next lookup is free again.
    expect(extender.postpone("a")).toBe(true);
    timers.fire(EXTENSION_DELAY_MS);
    await extender.shutdown();
    expect(extended).toEqual([]);
  });

  it("still puts off an extension that waited a minute for its turn", async () => {
    const barrier = createBarrier();
    const { extender, extended, clock, log, pass } = setup((id) =>
      id === "a" ? barrier.wait() : Promise.resolve(),
    );
    extender.extendLater("a", log);
    extender.extendLater("b", log);
    pass(EXTENSION_DELAY_MS);
    await barrier.reached;

    clock.advance(60 * SECOND);

    expect(extender.postpone("b")).toBe(true);
    barrier.release();
    await extender.shutdown();
    expect(extended).toEqual(["a"]);
  });

  it("does not count a wait for its turn after a lookup put the extension off", async () => {
    const barrier = createBarrier();
    const { extender, extended, clock, log, pass } = setup((id) =>
      id === "a" ? barrier.wait() : Promise.resolve(),
    );
    extender.extendLater("a", log);
    extender.extendLater("b", log);
    pass(EXTENSION_DELAY_MS);
    await barrier.reached;
    expect(extender.postpone("b")).toBe(true);

    // Due after one delay, then a minute behind the other channel.
    clock.advance(EXTENSION_DELAY_MS + 60 * SECOND);
    expect(extender.postpone("b")).toBe(true);

    // The delay before that wait still counts.
    for (let waited = 0; waited < 40; waited += 10) {
      clock.advance(10 * SECOND);
      expect(extender.postpone("b")).toBe(true);
    }
    clock.advance(9 * SECOND);
    expect(extender.postpone("b")).toBe(false);
    barrier.release();
    await extender.shutdown();
    expect(extended).toEqual(["a"]);
  });

  it("extends every waiting channel within a delay of the clock being set back", async () => {
    const { extender, extended, timers, clock, log } = setup();
    extender.extendLater("a", log);
    clock.advance(-60 * 60 * SECOND);
    extender.extendLater("b", log);

    timers.fire(EXTENSION_DELAY_MS);
    await vi.waitFor(() => expect(extended).toEqual(["a"]));
    await vi.waitFor(() => expect(timers.delays).toEqual([EXTENSION_DELAY_MS]));
    clock.advance(EXTENSION_DELAY_MS);
    timers.fire(EXTENSION_DELAY_MS);

    await vi.waitFor(() => expect(extended).toEqual(["a", "b"]));
  });

  it("extends first when the clock was set back after a lookup put the extension off", () => {
    const { extender, clock, log } = setup();
    extender.extendLater("a", log);
    expect(extender.postpone("a")).toBe(true);

    clock.advance(-60 * 60 * SECOND);

    expect(extender.postpone("a")).toBe(false);
  });

  it("logs a failed extension, goes on, and extends the channel after its next lookup", async () => {
    let failures = 1;
    const { extender, extended, log, pass } = setup(async (id) => {
      if (id === "a" && failures-- > 0) throw new Error("database is locked");
    });
    extender.extendLater("a", log);
    extender.extendLater("b", log);

    pass(EXTENSION_DELAY_MS);
    await vi.waitFor(() => expect(extended).toEqual(["a", "b"]));

    expect(log.lines).toEqual([
      {
        level: "warn",
        fields: { channelId: "a", err: expect.any(Error) },
        message: "Extending the schedule failed",
      },
    ]);
    extender.extendLater("a", log);
    // The pass that failed sets the next timer once it is over.
    await vi.waitFor(() => pass(EXTENSION_DELAY_MS));
    await vi.waitFor(() => expect(extended).toEqual(["a", "b", "a"]));
  });

  it("finishes the running extension at shutdown and starts no other", async () => {
    const barrier = createBarrier();
    const { extender, extended, timers, log, pass } = setup(() =>
      barrier.wait(),
    );
    extender.extendLater("a", log);
    extender.extendLater("b", log);
    pass(EXTENSION_DELAY_MS);
    await barrier.reached;

    let closed = false;
    const closing = extender.shutdown().then(() => (closed = true));
    extender.extendLater("c", log);
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    barrier.release();
    await closing;

    expect(extended).toEqual(["a"]);
    expect(timers.delays).toEqual([]);
  });

  it("cancels a waiting extension at shutdown", async () => {
    const { extender, timers, log } = setup();
    extender.extendLater("a", log);

    await extender.shutdown();

    expect(timers.delays).toEqual([]);
  });
});
