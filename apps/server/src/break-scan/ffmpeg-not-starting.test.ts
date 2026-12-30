import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { FfmpegStartError, MediaProbeError } from "@krazitv/media";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MediaItemRepository } from "../media-items/persistence/media-item-repository.js";
import { setUpBreakScanChannel } from "../testing/break-scan-channel-setup.js";
import { failure, FOUND, REST_MS } from "../testing/break-scan-setup.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { createBarrier } from "../testing/test-barrier.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";
import { BreakScanOverview } from "./overview/break-scan-overview.js";

afterEach(cleanUpTestEnvironment);

const NOT_STARTED = () => new FfmpegStartError("spawn ENOENT");

/** Gives the service far more turns than starting every file would take. */
async function letItSpin() {
  for (let turn = 0; turn < 200; turn += 1) await yieldToEventLoop();
}

/** Starts the channel setup, which plays "a" and "b", with Break Finder's report. */
async function setUp(places = 1) {
  const context = await setUpBreakScanChannel(places);
  const { db, service, clock, timers } = context;
  const overview = new BreakScanOverview({
    db,
    breakScans: service,
    mediaItems: new MediaItemRepository(db),
    now: clock.now,
  });
  /** Fails the nth check as one does whose FFmpeg never ran. */
  const failToStart = async (count: number) => {
    (await context.started(count)).reject(NOT_STARTED());
    await letItSpin();
  };
  /** Lets the service's own rest pass and look again. */
  const passRest = async () => {
    clock.advance(REST_MS);
    timers.fire(REST_MS);
    await letItSpin();
  };
  const tries = async () =>
    Object.fromEntries(
      (await context.scanRows()).map((row) => [row.media_item_id, row.tries]),
    );
  const upNext = async () =>
    (
      await overview.list({ list: "up_next", search: "", limit: 9, offset: 0 })
    ).files.map(({ item }) => item.id);
  return { ...context, overview, failToStart, passRest, tries, upNext };
}

describe("BreakScanService, while FFmpeg cannot be started", () => {
  it("uses up no try, starts no more until the next look, and goes on once it can", async () => {
    const context = await setUp();
    const { service, overview, log } = context;
    service.lookAgain();

    await context.failToStart(1);
    expect(context.checked()).toEqual(["a"]);
    await expect(context.tries()).resolves.toEqual({ a: 0 });
    expect(log.lines).toHaveLength(1);
    await expect(overview.status()).resolves.toMatchObject({
      state: "running",
      cannotUseFfmpeg: true,
      counts: { checking: 0, up_next: 2, failed: 0 },
      waiting: { forRetry: 0, forFile: 0 },
    });
    await expect(context.upNext()).resolves.toEqual(["a", "b"]);

    await context.passRest();
    await context.failToStart(2);
    await context.passRest();
    await context.failToStart(3);
    expect(context.checked()).toEqual(["a", "a", "a"]);
    await expect(context.tries()).resolves.toEqual({ a: 0 });

    await context.passRest();
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "a", "a", "a", "b"]);
    await expect(overview.status()).resolves.toMatchObject({
      state: "caught_up",
      cannotUseFfmpeg: false,
      counts: { checked: 2, failed: 0 },
    });
  });

  it("looks again with one timer, however many checks fail together", async () => {
    const context = await setUp(2);
    context.service.lookAgain();
    await context.started(2);
    for (const run of context.detector.started) run.reject(NOT_STARTED());
    await letItSpin();

    expect(context.checked()).toEqual(["a", "b"]);
    expect(context.timers.delays.filter((ms) => ms === REST_MS)).toHaveLength(
      1,
    );
  });

  it("keeps a file the owner asked for in line, and checks it first once FFmpeg starts", async () => {
    const context = await setUp();
    const { service, overview } = context;
    await service.request("d");
    await context.failToStart(1);

    expect(await service.read("d")).toMatchObject({
      request: "waiting",
      failureReason: null,
    });
    await expect(context.requested()).resolves.toEqual(["d"]);
    await expect(context.upNext()).resolves.toEqual(["d", "a", "b"]);
    await expect(overview.status()).resolves.toMatchObject({
      cannotUseFfmpeg: true,
    });

    await context.passRest();
    await context.checkAll();
    expect(context.checked()).toEqual(["d", "d", "a", "b"]);
  });

  it("tries at once when the owner asks again, and even while paused", async () => {
    const context = await setUp();
    const { service } = context;
    await service.pause();
    await service.request("d");
    await context.failToStart(1);
    await service.request("d");
    (await context.started(2)).resolve(FOUND);
    await context.settled("d");
    expect(service.progress().cannotUseFfmpeg).toBe(false);
  });

  it("says FFmpeg starts again while it still decodes, and after that is called off", async () => {
    const context = await setUp();
    const { service, overview, clock } = context;
    await service.request("d");
    await context.failToStart(1);
    await expect(service.read("d")).resolves.toMatchObject({
      request: "waiting",
      cannotUseFfmpeg: true,
    });

    await service.request("d");
    await context.started(2);
    // One that cannot start would look the same for a moment.
    await expect(overview.status()).resolves.toMatchObject({
      cannotUseFfmpeg: true,
    });
    clock.advance(5_000);
    await expect(overview.status()).resolves.toMatchObject({
      cannotUseFfmpeg: false,
      counts: { checking: 1 },
    });
    await expect(service.read("d")).resolves.toMatchObject({
      request: "checking",
      cannotUseFfmpeg: false,
    });

    await service.shutdown();
    expect(service.progress().cannotUseFfmpeg).toBe(false);
  });

  it("lets a media scan be what a waiting file waits for", async () => {
    const context = await setUp();
    const { service, scan } = context;
    await service.request("d");
    await context.failToStart(1);
    scan.running = true;

    await expect(service.read("d")).resolves.toMatchObject({
      request: "waiting",
      cannotUseFfmpeg: false,
    });
    // The tray still has to know, or it would spend its news as the scan ends.
    expect(service.progress().cannotUseFfmpeg).toBe(true);
    scan.running = false;
    await expect(service.read("d")).resolves.toMatchObject({
      cannotUseFfmpeg: true,
    });
  });

  it("does not take a file ffprobe failed on for a start of FFmpeg", async () => {
    const context = await setUp();
    const detector = new ControlledBreakDetector();
    const service = context.boot(
      Object.assign(detector, {
        readChapters: async (path: string) => {
          if (path.includes("a.mkv"))
            throw new MediaProbeError("exited_with_error", "Invalid data");
          return [];
        },
      }),
    );
    service.lookAgain();
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
    expect(detector.started[0]?.path).toContain("b.mkv");
    expect(service.progress().hasStartedUnasked).toBe(false);
    detector.started[0]?.reject(NOT_STARTED());
    await letItSpin();
    expect(service.progress()).toMatchObject({
      cannotUseFfmpeg: true,
      hasStartedUnasked: false,
    });
    await service.shutdown();
  });

  it("does not take a slow drive after a failed start for a decode", async () => {
    const context = await setUp();
    const { service, detector, clock } = context;
    const drive = createBarrier();
    let reads = 0;
    const slow = new ControlledBreakDetector();
    const booted = context.boot(
      Object.assign(slow, {
        readState: async (path: string) => {
          reads += 1;
          if (reads === 2) await drive.wait();
          return detector.readState(path);
        },
      }),
    );
    await service.shutdown();
    booted.lookAgain();
    await vi.waitFor(() => expect(slow.started).toHaveLength(1));
    slow.started[0]?.reject(NOT_STARTED());
    await drive.reached;
    clock.advance(5_000);
    expect(booted.progress().hasStartedUnasked).toBe(false);

    drive.release();
    await letItSpin();
    expect(booted.progress()).toMatchObject({
      cannotUseFfmpeg: true,
      hasStartedUnasked: false,
    });
    await booted.shutdown();
  });

  it("stops counting FFmpeg's time as its run ends, not once its version is known", async () => {
    const context = await setUp();
    const { service, clock } = context;
    service.lookAgain();
    const run = await context.started(1);
    run.failRun();
    clock.advance(5_000);
    expect(service.progress().hasStartedUnasked).toBe(false);
    run.reject(NOT_STARTED());
    await letItSpin();
    expect(service.progress()).toMatchObject({
      cannotUseFfmpeg: true,
      hasStartedUnasked: false,
    });

    // Paused while the version is waited for, it says no more than before.
    await context.passRest();
    (await context.started(2)).failRun();
    clock.advance(5_000);
    await service.pause();
    await letItSpin();
    expect(service.progress()).toMatchObject({
      cannotUseFfmpeg: true,
      hasStartedUnasked: false,
    });

    // One that turns out to work did start, however short its run was.
    await service.resume();
    const bad = await context.started(3);
    bad.failRun();
    bad.reject(failure());
    await letItSpin();
    expect(service.progress()).toMatchObject({
      cannotUseFfmpeg: false,
      hasStartedUnasked: true,
    });
  });

  it("says FFmpeg starts while one check decodes beside one it could not start for", async () => {
    const context = await setUp(2);
    context.service.lookAgain();
    await context.started(2);
    context.clock.advance(5_000);
    context.detector.started[0]?.reject(NOT_STARTED());
    await letItSpin();
    expect(context.service.progress()).toMatchObject({
      cannotUseFfmpeg: false,
      running: new Map([["b", expect.any(Number)]]),
    });
  });

  it("does not say that work began by itself until FFmpeg started on a file", async () => {
    const context = await setUp();
    const { service, clock } = context;
    service.lookAgain();
    await context.started(1);
    expect(service.progress().hasStartedUnasked).toBe(false);
    await context.failToStart(1);
    expect(service.progress().hasStartedUnasked).toBe(false);

    await context.passRest();
    await context.started(2);
    clock.advance(5_000);
    expect(service.progress().hasStartedUnasked).toBe(true);
  });

  it("still counts the tries of a file that FFmpeg starts on and fails", async () => {
    const context = await setUp();
    const { service, overview } = context;
    await service.pause();
    await service.request("d");
    await context.failToStart(1);
    await service.request("d");

    (await context.started(2)).reject(failure());
    await letItSpin();
    await context.passAnHour();
    // A start that fails between its two tries takes neither.
    await context.failToStart(3);
    await expect(context.tries()).resolves.toEqual({ d: 1 });
    await context.passRest();
    (await context.started(4)).reject(failure());
    await context.settled("d");
    await expect(overview.status()).resolves.toMatchObject({
      cannotUseFfmpeg: false,
      counts: { failed: 1 },
    });
  });

  it("gives up a file that ended the server twice, whatever failed to start between", async () => {
    const context = await setUp();
    /** Starts a server on its own drive, and leaves its first check unfinished. */
    const boot = async () => {
      const detector = new ControlledBreakDetector();
      const service = context.boot(detector);
      service.lookAgain();
      const run = await vi.waitFor(() => {
        expect(detector.started).toHaveLength(1);
        return detector.started[0];
      });
      return { service, run };
    };
    await boot();
    const { service, run } = await boot();
    await expect(context.tries()).resolves.toEqual({ a: 2 });
    run?.reject(NOT_STARTED());
    await letItSpin();
    await expect(context.tries()).resolves.toEqual({ a: 1 });
    await service.shutdown();

    await boot();
    const last = await boot();
    expect(last.run?.path).toContain("b.mkv");
    await expect(context.service.read("a")).resolves.toMatchObject({
      state: "failed",
    });
  });

  it("holds an ffprobe that cannot be started against no file either", async () => {
    const context = await setUp();
    const service = context.boot(
      Object.assign(new ControlledBreakDetector(), {
        readChapters: async () => {
          throw new MediaProbeError("spawn_failed", "spawn EAGAIN");
        },
      }),
    );
    service.lookAgain();
    await vi.waitFor(() =>
      expect(service.progress().cannotUseFfmpeg).toBe(true),
    );
    await letItSpin();
    await expect(context.tries()).resolves.toEqual({ a: 0 });
    await service.shutdown();
  });
});
