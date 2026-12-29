import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setUpBreakScanChannel } from "../testing/break-scan-channel-setup.js";
import { FOUND, HOUR, MINUTE } from "../testing/break-scan-setup.js";
import { createBarrier } from "../testing/test-barrier.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

/** How long after storage failed the service looks again by itself. */
const STORAGE_REST_MS = 10 * MINUTE;
const ALL = ["a", "b", "c", "d"];
const DISK_FULL = new Error("database or disk is full");

/** Gives the service far more turns than starting every file would take. */
async function letItSpin() {
  for (let turn = 0; turn < 200; turn += 1) await yieldToEventLoop();
}

/** Starts the channel setup with all four files played by its channel. */
async function setUp(places = 1) {
  const context = await setUpBreakScanChannel(places);
  const { db, breaks, clock, timers, detector, service } = context;
  await context.addToChannel("c");
  await context.addToChannel("d");
  const tried: string[] = [];
  const startTry = breaks.startTry.bind(breaks);
  /** Records every try; one takes this many turns of the event loop to store. */
  const recordTries = (turns = 0) =>
    vi.spyOn(breaks, "startTry").mockImplementation(async (target, now) => {
      tried.push(target.mediaItemId);
      for (let turn = 0; turn < turns; turn += 1) await yieldToEventLoop();
      return startTry(target, now);
    });
  const setWritable = (isWritable: boolean) =>
    sql`pragma query_only = ${sql.lit(isWritable ? 0 : 1)}`.execute(db);
  /** Has the database refuse what is found in "a", and nothing else. */
  const refuseResultOfA = () =>
    sql`create trigger refuse_a before insert on media_break_candidates
      when new.media_item_id = 'a' begin select raise(abort, 'refused'); end`.execute(
      db,
    );
  let settled = 0;
  /** Ends every check well as it starts, until no more do. */
  const settleAll = async () => {
    for (let turn = 0; turn < 400; turn += 1) {
      const started = detector.started.slice(settled);
      settled += started.length;
      for (const check of started) check.resolve(FOUND);
      await yieldToEventLoop();
    }
  };
  /** Lets this long pass and the timer set for it go off. */
  const pass = (delayMs: number) => {
    clock.advance(delayMs);
    timers.fire(delayMs);
  };
  const storageTimers = () =>
    timers.delays.filter((delay) => delay === STORAGE_REST_MS);
  const running = () => [...service.progress().running.keys()];
  return {
    ...context,
    tried,
    recordTries,
    setWritable,
    refuseResultOfA,
    settleAll,
    pass,
    storageTimers,
    running,
  };
}

describe("BreakScanService, with a database that cannot be written", () => {
  const cases = ["asked for", "chosen by itself"].flatMap((origin) =>
    // A try that fails late frees its place while the next file is looked for.
    [0, 2].flatMap((turns) => [
      { origin, turns, places: 1, tries: ["a"] },
      { origin, turns, places: 2, tries: turns === 0 ? ["a"] : ["a", "b"] },
    ]),
  );

  it.each(cases)(
    "tries $tries once until the next look: $origin, $places at once, failing after $turns turns",
    async ({ origin, turns, places, tries }) => {
      const context = await setUp(places);
      const { service, scan, log, tried } = context;
      scan.running = true;
      if (origin === "asked for") {
        for (const id of ALL) await service.request(id);
      }
      context.recordTries(turns);

      await context.setWritable(false);
      scan.running = false;
      service.lookAgain();
      await letItSpin();
      expect(tried).toEqual(tries);
      expect(log.lines).toHaveLength(tries.length);
      service.lookAgain();
      await letItSpin();
      expect(tried).toEqual([...tries, ...tries]);

      await context.setWritable(true);
      service.lookAgain();
      await context.checkAll();
      expect(context.checked()).toEqual(ALL);
    },
  );

  it.each([1, 2, 3])(
    "looks again by itself with one timer, however many of %i checks failed, until it can be written",
    async (places) => {
      const context = await setUp(places);
      const { service, tried } = context;
      context.recordTries(5);
      await context.setWritable(false);
      service.lookAgain();
      await letItSpin();
      expect(tried).toEqual(ALL.slice(0, places));
      expect(context.storageTimers()).toHaveLength(1);

      context.pass(STORAGE_REST_MS);
      await letItSpin();
      // Those that failed go behind the others.
      expect(tried).toEqual(ALL.slice(0, places * 2));
      expect(context.storageTimers()).toHaveLength(1);

      await context.setWritable(true);
      context.pass(STORAGE_REST_MS);
      await context.settleAll();
      context.pass(HOUR);
      await context.settleAll();
      expect(context.checked().toSorted()).toEqual(ALL);
      expect(context.timers.delays).toEqual([]);
    },
  );

  it("does not put its next look off when more checks fail", async () => {
    const context = await setUp(2);
    context.service.lookAgain();
    await context.started(2);
    const [first, second] = context.detector.started;
    vi.spyOn(context.breaks, "finish").mockRejectedValue(DISK_FULL);
    first?.resolve(FOUND);
    await letItSpin();
    const setTimer = vi.spyOn(context.timers, "setTimeout");
    second?.resolve(FOUND);
    await letItSpin();

    expect(context.running()).toEqual([]);
    expect(setTimer).not.toHaveBeenCalledWith(
      expect.any(Function),
      STORAGE_REST_MS,
    );
    expect(context.storageTimers()).toHaveLength(1);
  });

  it("looks again by itself after a look that could not be read", async () => {
    const context = await setUp();
    vi.spyOn(context.breaks, "findNextRequested")
      .mockRejectedValueOnce(DISK_FULL)
      .mockRejectedValueOnce(DISK_FULL);
    context.service.lookAgain();
    await letItSpin();
    expect(context.timers.delays).toEqual([STORAGE_REST_MS]);

    context.pass(STORAGE_REST_MS);
    await letItSpin();
    expect(context.timers.delays).toEqual([STORAGE_REST_MS]);

    context.pass(STORAGE_REST_MS);
    await context.settleAll();
    expect(context.checked()).toEqual(ALL);
    expect(context.timers.delays).toEqual([]);
  });

  it("leaves no timer when storing fails during a shutdown", async () => {
    const context = await setUp(2);
    context.service.lookAgain();
    await context.started(2);
    vi.spyOn(context.breaks, "giveBackTry").mockRejectedValue(DISK_FULL);

    await context.service.shutdown();

    expect(context.log.lines).toHaveLength(2);
    expect(context.timers.delays).toEqual([]);
  });

  it("cancels its next look at a shutdown", async () => {
    const context = await setUp();
    await context.setWritable(false);
    context.service.lookAgain();
    await letItSpin();
    expect(context.storageTimers()).toHaveLength(1);

    await context.service.shutdown();
    expect(context.timers.delays).toEqual([]);
  });
});

describe("BreakScanService, looking again after storage failed", () => {
  it("starts nothing while paused but what the owner asks for then", async () => {
    const context = await setUp();
    const { service, breaks } = context;
    service.lookAgain();
    await context.started(1);
    vi.spyOn(breaks, "giveBackTry").mockRejectedValueOnce(DISK_FULL);
    await service.pause();
    await letItSpin();
    expect(context.storageTimers()).toHaveLength(1);

    context.pass(STORAGE_REST_MS);
    await letItSpin();
    expect(context.checked()).toEqual(["a"]);
    expect(context.timers.delays).toEqual([]);

    await service.request("c");
    (await context.started(2)).resolve(FOUND);
    await letItSpin();
    expect(context.checked()).toEqual(["a", "c"]);

    // The check the pause stopped was not decoded, so it does not wait.
    await service.resume();
    await context.settleAll();
    expect(context.checked()).toEqual(["a", "c", "a", "b", "d"]);
  });

  it("starts nothing beside a media scan, whose end starts the work", async () => {
    const context = await setUp();
    const { service, scan, tried } = context;
    context.recordTries();
    await context.setWritable(false);
    service.lookAgain();
    await letItSpin();
    await context.setWritable(true);

    scan.running = true;
    context.pass(STORAGE_REST_MS);
    await letItSpin();
    expect(tried).toEqual(["a"]);
    expect(context.storageTimers()).toEqual([]);

    scan.running = false;
    service.lookAgain();
    await context.settleAll();
    expect(context.checked()).toEqual(ALL);
  });
});

describe("BreakScanService, with one file whose result is never stored", () => {
  it.each(
    ["asked for", "chosen by itself"].flatMap((origin) =>
      [1, 2, 3].map((places) => ({ origin, places })),
    ),
  )(
    "decodes it once an hour and checks the others: $origin, $places at once",
    async ({ origin, places }) => {
      const context = await setUp(places);
      const { service, timers } = context;
      await context.refuseResultOfA();
      if (origin === "asked for") await service.request("a");
      else service.lookAgain();
      await context.settleAll();
      context.pass(STORAGE_REST_MS);
      await context.settleAll();
      expect(context.checked().toSorted()).toEqual(ALL);
      expect(timers.delays).toEqual([HOUR]);

      context.pass(HOUR);
      await context.settleAll();
      expect(context.checked().toSorted()).toEqual(["a", ...ALL]);
      context.pass(STORAGE_REST_MS);
      await context.settleAll();
      expect(context.checked()).toHaveLength(ALL.length + 1);

      await sql`drop trigger refuse_a`.execute(context.db);
      await service.request("a");
      await context.settleAll();
      await expect(service.read("a")).resolves.toMatchObject({
        state: "checked",
      });
    },
  );
});

describe("BreakScanService, when neither a result nor its try is stored", () => {
  it("never gives the file up as one that stopped kraziTV", async () => {
    const context = await setUp();
    const { service, breaks } = context;
    for (const count of [1, 2, 3]) {
      service.lookAgain();
      const check = await context.started(count);
      vi.spyOn(breaks, "finish").mockRejectedValueOnce(DISK_FULL);
      vi.spyOn(breaks, "giveBackTry").mockRejectedValueOnce(DISK_FULL);
      check.resolve(FOUND);
      await letItSpin();
      await expect(context.scanRows()).resolves.toMatchObject([
        { media_item_id: "a", state: "unchecked", tries: 1 },
      ]);
      // The try still owed may fail to be given back again, before any decode.
      if (count === 2) {
        vi.spyOn(breaks, "giveBackTry").mockRejectedValueOnce(DISK_FULL);
        service.lookAgain();
        await letItSpin();
        expect(context.checked()).toEqual(["a", "a"]);
      }
    }

    service.lookAgain();
    (await context.started(4)).resolve(FOUND);
    await letItSpin();
    expect(context.checked().slice(0, 4)).toEqual(["a", "a", "a", "a"]);
    await expect(service.read("a")).resolves.toMatchObject({
      state: "checked",
    });
  });
});

describe("BreakScanService, when an earlier look's check cannot be stored", () => {
  it.each(
    ["a request", "another look", "a resume"].flatMap((what) =>
      [2, 3].map((places) => ({ what, places })),
    ),
  )("goes on with $what, $places at once", async ({ what, places }) => {
    const context = await setUp(places);
    const { service, breaks, setItem } = context;
    // Nothing else is started until the new look, so that "a" runs alone.
    for (const id of ["b", "c", "d"]) await setItem(id, { status: "missing" });
    await service.request("a");
    const check = await context.started(1);
    await letItSpin();
    if (what === "a resume") await service.pause();
    await letItSpin();
    for (const id of ["b", "c", "d"]) {
      await setItem(id, { status: "available" });
    }
    const barrier = createBarrier();
    const find = breaks.findNextRequested.bind(breaks);
    vi.spyOn(breaks, "findNextRequested").mockImplementationOnce(
      async (waiting) => {
        await barrier.wait();
        return find(waiting);
      },
    );
    vi.spyOn(breaks, "finish").mockRejectedValueOnce(DISK_FULL);
    if (what === "a request") await service.request("d");
    else if (what === "another look") service.lookAgain();
    else await service.resume();
    await barrier.reached;

    check.resolve(FOUND);
    await letItSpin();
    barrier.release();
    await letItSpin();

    expect(context.log.lines).toHaveLength(1);
    expect(context.running()).toEqual(
      what === "a request" ? ["d"] : ["b", "c", "d"].slice(0, places),
    );
  });
});
