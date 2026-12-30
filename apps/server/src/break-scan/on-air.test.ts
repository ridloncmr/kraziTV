import { afterEach, expect, it, vi } from "vitest";

import { setUpBreakScanChannel } from "../testing/break-scan-channel-setup.js";
import { FOUND } from "../testing/break-scan-setup.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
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
