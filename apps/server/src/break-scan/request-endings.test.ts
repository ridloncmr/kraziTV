import { BreakDetectionError } from "@krazitv/media";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeFromCatalog } from "../catalog-removal/writes/remove-from-catalog.js";
import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import { setUpBreakScanChannel } from "../testing/break-scan-channel-setup.js";
import { FOUND, HOUR } from "../testing/break-scan-setup.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const REPLACED = { fileSize: 900, fileModifiedAt: 2_600 };
const GONE = { fileSize: null, fileModifiedAt: null };
const failure = () => new BreakDetectionError("FFmpeg exited with code 1");

/** Asks for "d", which no channel plays, so only its request has it checked. */
async function setUpRequest(item: object = {}) {
  const context = await setUpBreakScanChannel();
  const { db, service, clock, timers, detector, setItem } = context;
  await setItem("a", { status: "missing" });
  await setItem("b", { status: "missing" });
  if (Object.keys(item).length > 0) await setItem("d", item);
  const requested = async () =>
    (await db.selectFrom("media_break_requests").selectAll().execute()).map(
      (row) => row.media_item_id,
    );
  /** Waits until a check of "d" left its row like this. */
  const left = (row: object) =>
    vi.waitFor(async () =>
      expect(await context.scanRows()).toMatchObject([row]),
    );
  /** Lets the hour pass and the timer the idle service set go off. */
  const passAnHour = async () => {
    await vi.waitFor(() => expect(timers.delays).toEqual([HOUR]));
    clock.advance(HOUR);
    timers.fire(HOUR);
  };
  /** Replaces "d" on the disk during its nth check. */
  const replaceDuring = async (count: number) => {
    const check = await context.started(count);
    detector.stamp = REPLACED;
    check.resolve(FOUND);
    await left({ state: "failed", tries: 0 });
  };
  /** Stands for a scan that catalogs the replaced file and ends. */
  const catalogReplaced = async () => {
    await setItem("d", {
      probed_file_size: REPLACED.fileSize,
      probed_file_modified_at: REPLACED.fileModifiedAt,
    });
    service.lookAgain();
  };
  /** Checks "d" to the end and expects that to be the end of its request. */
  const isCheckedAtLast = async (count: number) => {
    (await context.started(count)).resolve(FOUND);
    await left({ state: "checked", tries: 0 });
    expect(await requested()).toEqual([]);
    await expect(service.read("d")).resolves.toMatchObject({ isChecked: true });
  };
  await service.request("d");
  return {
    ...context,
    requested,
    left,
    passAnHour,
    replaceDuring,
    catalogReplaced,
    isCheckedAtLast,
  };
}

describe("BreakScanService, ending a request", () => {
  it("ends it once the file was checked", async () => {
    const context = await setUpRequest();
    await context.isCheckedAtLast(1);
  });

  it("ends it at the second failure, not the first", async () => {
    const context = await setUpRequest();
    (await context.started(1)).reject(failure());
    await context.left({ state: "failed", tries: 1 });
    expect(await context.requested()).toEqual(["d"]);

    await context.passAnHour();
    (await context.started(2)).reject(failure());
    await context.left({ state: "failed", tries: 2 });
    expect(await context.requested()).toEqual([]);
  });

  it("counts a failure of a check it was asked for again during as its first", async () => {
    const context = await setUpRequest();
    const check = await context.started(1);
    // Gives back every try, the one under way included.
    await context.service.request("d");
    check.reject(failure());
    await context.left({ state: "failed", tries: 1 });
    expect(await context.requested()).toEqual(["d"]);

    await context.passAnHour();
    (await context.started(2)).reject(failure());
    await context.left({ state: "failed", tries: 2 });
    expect(await context.requested()).toEqual([]);
  });

  it("ends it once kraziTV has stopped during both checks", async () => {
    const context = await setUpRequest();
    await context.started(1);
    // The services before never learn how their checks ended, as in a crash.
    const second = new ControlledBreakDetector();
    context.boot(second).lookAgain();
    await vi.waitFor(() => expect(second.started).toHaveLength(1));
    expect(await context.requested()).toEqual(["d"]);

    const last = context.boot(new ControlledBreakDetector());
    last.lookAgain();
    await context.left({ state: "failed", tries: 2 });
    expect(await context.requested()).toEqual([]);
    await last.shutdown();
  });

  it("ends it when the file is removed from the catalog", async () => {
    const context = await setUpRequest();
    await context.started(1);
    const removed = { mediaItemIds: ["d"] };
    await runImmediateTransaction(context.db, (trx) =>
      removeFromCatalog(trx, removed, FIXTURE_TIME),
    );
    context.service.stopRemoved(removed);
    await context.service.shutdown();
    expect(await context.requested()).toEqual([]);
  });
});

describe("BreakScanService, trying a file after a look that counted no try", () => {
  const UNKNOWN = { probed_file_size: null, probed_file_modified_at: null };
  /** Has "d" looked at once without a try, then right again an hour later. */
  const looks: [string, () => ReturnType<typeof setUpRequest>][] = [
    [
      "found changed before it was opened, then put back",
      async () => {
        const context = await setUpRequest({ status: "missing" });
        const { detector, service, setItem } = context;
        const { stamp } = detector;
        detector.stamp = REPLACED;
        await setItem("d", { status: "available" });
        await service.request("d");
        await context.left({ state: "failed", tries: 0 });
        detector.stamp = stamp;
        await context.passAnHour();
        return context;
      },
    ],
    [
      "replaced during its check, then put back",
      async () => {
        const context = await setUpRequest();
        const { stamp } = context.detector;
        await context.replaceDuring(1);
        context.detector.stamp = stamp;
        await context.passAnHour();
        return context;
      },
    ],
    [
      "given another length by a scan during its check",
      async () => {
        const context = await setUpRequest();
        const check = await context.started(1);
        await context.setItem("d", { duration_ms: 5_000_000 });
        check.resolve(FOUND);
        await context.left({ state: "failed", tries: 0 });
        await context.passAnHour();
        return context;
      },
    ],
    [
      "still being copied during its check, with no state cataloged",
      async () => {
        const context = await setUpRequest(UNKNOWN);
        await context.replaceDuring(1);
        await context.passAnHour();
        return context;
      },
    ],
  ];

  it.each(looks)(
    "gives a file %s its retry after a failure",
    async (_, look) => {
      const context = await look();
      const next = context.detector.started.length + 1;
      (await context.started(next)).reject(failure());
      await context.left({ state: "failed", tries: 1 });
      expect(await context.requested()).toEqual(["d"]);

      await context.passAnHour();
      (await context.started(next + 1)).reject(failure());
      await context.left({ state: "failed", tries: 2 });
      expect(await context.requested()).toEqual([]);
    },
  );

  it.each(looks)("gives a file %s its retry after a crash", async (_, look) => {
    const context = await look();
    const count = context.detector.started.length + 1;
    await context.started(count);
    // The service before never learns how its check ended, as in a crash.
    const next = new ControlledBreakDetector();
    next.stamp = context.detector.stamp;
    const service = context.boot(next);
    service.lookAgain();
    await vi.waitFor(() => expect(next.started).toHaveLength(1));
    expect(await context.requested()).toEqual(["d"]);

    next.started[0]?.reject(failure());
    await context.left({ state: "failed", tries: 2 });
    expect(await context.requested()).toEqual([]);
    await service.shutdown();
  });
});

describe("BreakScanService, keeping a request", () => {
  it("keeps it for a file replaced during its first check and cataloged hours later", async () => {
    const context = await setUpRequest();
    await context.replaceDuring(1);

    // Looked at every hour, but another file than the cataloged is not opened.
    const startTry = vi.spyOn(context.breaks, "startTry");
    for (const looks of [1, 2, 3]) {
      await context.passAnHour();
      await vi.waitFor(() => expect(startTry).toHaveBeenCalledTimes(looks));
      await context.left({
        state: "failed",
        tries: 0,
        failure_reason: "The file changed since the last media scan",
      });
    }
    expect(context.checked()).toEqual(["d"]);
    expect(await context.requested()).toEqual(["d"]);

    await context.catalogReplaced();
    await context.isCheckedAtLast(2);
  });

  it("keeps it for a file that changes during both checks and is put back", async () => {
    const context = await setUpRequest();
    const { stamp } = context.detector;
    for (const count of [1, 2]) {
      await context.replaceDuring(count);
      context.detector.stamp = stamp;
      await context.passAnHour();
    }
    await context.isCheckedAtLast(3);
  });

  it("keeps it for a file the catalog knows no state of that changes during both checks", async () => {
    const context = await setUpRequest({
      probed_file_size: null,
      probed_file_modified_at: null,
    });
    const { stamp } = context.detector;
    for (const count of [1, 2]) {
      await context.replaceDuring(count);
      context.detector.stamp = stamp;
      await context.passAnHour();
    }
    await context.isCheckedAtLast(3);
  });

  it.each(["is not on the disk", "is on a media root that cannot be read"])(
    "keeps it for a file that %s",
    async (what) => {
      const context = await setUpRequest();
      const { detector, service } = context;
      const { stamp } = detector;
      const check = await context.started(1);
      detector.stamp = GONE;
      detector.isRootListed = what === "is not on the disk";
      check.reject(failure());
      await context.left({ state: "unchecked", tries: 0 });
      expect(await context.requested()).toEqual(["d"]);

      detector.stamp = stamp;
      detector.isRootListed = true;
      await flushMicrotasks(20);
      service.lookAgain();
      await context.isCheckedAtLast(2);
    },
  );

  it("looks at a changed file at once when the owner asks again, then hourly", async () => {
    const context = await setUpRequest();
    await context.replaceDuring(1);
    const startTry = vi.spyOn(context.breaks, "startTry");
    await context.service.request("d");
    await context.left({ state: "failed", tries: 0 });
    await context.passAnHour();
    await vi.waitFor(() => expect(startTry).toHaveBeenCalledTimes(2));
    await context.left({ state: "failed", tries: 0 });
    await vi.waitFor(() => expect(context.timers.delays).toEqual([HOUR]));
    expect(startTry).toHaveBeenCalledTimes(2);
    expect(context.checked()).toEqual(["d"]);
  });

  it("keeps it through a shutdown", async () => {
    const context = await setUpRequest();
    await context.started(1);
    await context.service.shutdown();
    expect(await context.requested()).toEqual(["d"]);
  });
});
