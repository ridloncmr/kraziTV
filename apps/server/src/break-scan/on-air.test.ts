import { afterEach, expect, it, vi } from "vitest";

import { setUpBreakScanChannel } from "../testing/break-scan-channel-setup.js";
import { insertTitledItems } from "../testing/catalog-fixtures.js";
import { FOUND } from "../testing/break-scan-setup.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
import { createBarrier } from "../testing/test-barrier.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

/** Four places, four shows to check, and a channel on the air when told. */
async function setUp({ isOnAir }: { isOnAir: boolean }) {
  const context = await setUpBreakScanChannel(4);
  const { addToChannel, air, detector, service } = context;
  await addToChannel("c");
  await addToChannel("d");
  air.hasWorkers = isOnAir;
  service.lookAgain();
  /** Waits for that many checks since the start, and sees that no more come. */
  const startedOnly = async (count: number) => {
    await vi.waitFor(() => expect(detector.started).toHaveLength(count));
    await flushMicrotasks(50);
    expect(detector.started).toHaveLength(count);
  };
  return { ...context, startedOnly };
}

it("checks two files at once while a channel is on the air", async () => {
  const { detector, service, startedOnly } = await setUp({ isOnAir: true });

  await startedOnly(2);
  expect(service.progress().maxRunning).toBe(2);
  detector.started[0]?.resolve(FOUND);
  await startedOnly(3);
  expect(service.progress().running.size).toBe(2);
});

it("takes every place again once no channel is on the air", async () => {
  const { air, detector, service, startedOnly } = await setUp({
    isOnAir: true,
  });
  await startedOnly(2);

  air.hasWorkers = false;
  expect(service.progress().maxRunning).toBe(4);
  detector.started[0]?.resolve(FOUND);
  await startedOnly(4);
  expect(service.progress().running.size).toBe(3);
});

/** Stands for a viewer who tunes in to a channel nobody was watching. */
function tuneIn({
  air,
  service,
}: Pick<
  Awaited<ReturnType<typeof setUpBreakScanChannel>>,
  "air" | "service"
>): void {
  air.hasWorkers = true;
  service.giveWay();
}

it("stops the checks beyond two as a channel starts, and checks those files first after", async () => {
  const context = await setUp({ isOnAir: false });
  const { air, checked, detector, scanRows, service, startedOnly } = context;
  await insertTitledItems(context.db, ["e"]);
  await context.addToChannel("e");
  await startedOnly(4);

  tuneIn(context);

  expect(detector.started.map(({ stop }) => stop.signal.aborted)).toEqual([
    false,
    false,
    true,
    true,
  ]);
  await vi.waitFor(() => expect(service.progress().running.size).toBe(2));
  await startedOnly(4);
  const tries = (await scanRows()).map((row) => [row.media_item_id, row.tries]);
  expect(Object.fromEntries(tries)).toEqual({ a: 1, b: 1, c: 0, d: 0 });
  const { files } = await service.filesLeft();
  expect(files.map(({ mediaItemId }) => mediaItemId)).toEqual([
    "a",
    "b",
    "c",
    "d",
    "e",
  ]);

  detector.started[0]?.resolve(FOUND);
  await startedOnly(5);
  detector.started[1]?.resolve(FOUND);
  await startedOnly(6);
  expect(checked()).toEqual(["a", "b", "c", "d", "c", "d"]);

  air.hasWorkers = false;
  await context.checkAll();
  expect(checked()).toEqual(["a", "b", "c", "d", "c", "d", "e"]);
});

it("keeps the owner's request for a file it stops, which goes first after", async () => {
  const context = await setUp({ isOnAir: false });
  const { checked, detector, requested, service, startedOnly } = context;
  await startedOnly(4);
  await service.request("d");

  tuneIn(context);
  await vi.waitFor(() => expect(service.progress().running.size).toBe(2));

  expect(await requested()).toEqual(["d"]);
  expect((await service.read("d"))?.request).toBe("waiting");
  detector.started[0]?.resolve(FOUND);
  await startedOnly(5);
  expect(checked().at(-1)).toBe("d");
});

it("stops nothing when a second channel starts beside two checks", async () => {
  const context = await setUp({ isOnAir: true });
  await context.startedOnly(2);

  tuneIn(context);
  await context.startedOnly(2);

  expect(context.service.progress().running.size).toBe(2);
});

it("loses no file when a channel starts while the next one is chosen", async () => {
  const context = await setUpBreakScanChannel(4);
  const { air, breaks, checked, service } = context;
  await context.addToChannel("c");
  await context.addToChannel("d");
  const barrier = createBarrier();
  const findLeft = breaks.findLeft.bind(breaks);
  let reads = 0;
  vi.spyOn(breaks, "findLeft").mockImplementation(async (...given) => {
    const target = await findLeft(...given);
    reads += 1;
    if (reads === 3) await barrier.wait();
    return target;
  });
  service.lookAgain();
  await barrier.reached;

  tuneIn(context);
  barrier.release();
  await flushMicrotasks(50);
  expect(checked()).toEqual(["a", "b"]);

  air.hasWorkers = false;
  await context.checkAll();
  expect(checked()).toEqual(["a", "b", "c", "d"]);
});
