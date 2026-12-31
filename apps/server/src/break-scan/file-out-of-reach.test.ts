import { afterEach, describe, expect, it, vi } from "vitest";

import { setUpBreakScanChannel } from "../testing/break-scan-channel-setup.js";
import { FOUND, GONE, HOUR, REST_MS } from "../testing/break-scan-setup.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

/** Asks for "d" while it cannot be reached, and waits until that is known. */
async function setUp(isRootListed: boolean) {
  const context = await setUpBreakScanChannel();
  const { service, detector, timers } = context;
  const { stamp } = detector;
  detector.stamp = GONE;
  detector.isRootListed = isRootListed;
  await service.request("d");
  const restMs = isRootListed ? HOUR : REST_MS;
  await vi.waitFor(() => expect(timers.delays).toContain(restMs));
  /** Plugs the drive back in, or puts the file back. */
  const bringBack = () => {
    detector.stamp = stamp;
    detector.isRootListed = true;
  };
  return { ...context, restMs, bringBack };
}

describe("BreakScanService, reading a file that cannot be reached", () => {
  it.each([
    ["the media root cannot be read", false],
    ["the file is not on the disk", true],
  ])(
    "says so while %s, and no longer once a look by itself finds it",
    async (_, isRootListed) => {
      const context = await setUp(isRootListed);
      const { service, detector, clock, timers, restMs } = context;
      const readState = vi.spyOn(detector, "readState");
      const assertListed = vi.spyOn(detector, "assertListed");
      for (let read = 0; read < 3; read += 1) {
        await expect(service.read("d")).resolves.toMatchObject({
          request: "waiting",
          isOutOfReach: true,
          cannotUseFfmpeg: false,
        });
      }
      // Reading is only remembering: a dead drive could hold up the server.
      expect(readState).not.toHaveBeenCalled();
      expect(assertListed).not.toHaveBeenCalled();

      context.bringBack();
      clock.advance(restMs);
      timers.fire(restMs);
      const check = await context.started(1);
      await expect(service.read("d")).resolves.toMatchObject({
        request: "checking",
        isOutOfReach: false,
      });
      check.resolve(FOUND);
      await expect(context.settled("d")).resolves.toMatchObject({
        isChecked: true,
        isOutOfReach: false,
      });
    },
  );

  it("looks again at once when the owner asks again", async () => {
    const context = await setUp(false);
    context.bringBack();
    await context.service.request("d");
    (await context.started(1)).resolve(FOUND);
    await expect(context.settled("d")).resolves.toMatchObject({
      isOutOfReach: false,
    });
  });

  it("says it of a file on the disk only while its own media root cannot be read", async () => {
    const onRoot = await setUp(false);
    await expect(onRoot.service.read("c")).resolves.toMatchObject({
      isOutOfReach: true,
    });
    const missing = await setUp(true);
    await expect(missing.service.read("c")).resolves.toMatchObject({
      isOutOfReach: false,
    });
  });

  it("lets a media scan be what the file waits for", async () => {
    const { service, scan } = await setUp(false);
    scan.running = true;
    await expect(service.read("d")).resolves.toMatchObject({
      request: "waiting",
      isOutOfReach: false,
    });
    scan.running = false;
    await expect(service.read("d")).resolves.toMatchObject({
      isOutOfReach: true,
    });
  });

  it("tells a file the last media scan did not find apart, which only another scan brings back", async () => {
    const context = await setUp(true);
    const { service, setItem } = context;
    await expect(service.read("d")).resolves.toMatchObject({
      isAvailable: true,
      isOutOfReach: true,
    });
    await setItem("d", { status: "missing" });
    // As the end of a scan does, which has every file looked for again.
    service.lookAgain();
    const gone = {
      request: "waiting",
      isAvailable: false,
      isOutOfReach: false,
    };
    await expect(service.read("d")).resolves.toMatchObject(gone);

    // Back on the disk, but no look or request finds it.
    context.bringBack();
    service.lookAgain();
    for (const [index, id] of ["a", "b"].entries()) {
      (await context.started(index + 1)).resolve(FOUND);
      await context.settled(id);
    }
    await expect(service.request("d")).resolves.toBe("unavailable");
    await expect(service.read("d")).resolves.toMatchObject(gone);
    expect(context.checked()).not.toContain("d");

    await setItem("d", { status: "available" });
    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toContain("d");
    await expect(service.read("d")).resolves.toMatchObject({
      request: null,
      isAvailable: true,
      isChecked: true,
    });
  });
});
