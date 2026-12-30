import { describe, expect, it, vi } from "vitest";

import { SignalError, type TransitionCandidate } from "./index.js";
import { FakeClock } from "./testing/fake-clock.js";
import { InMemoryTransitionCoordinator } from "./testing/in-memory-transition-coordinator.js";

const candidate: TransitionCandidate = {
  channelId: "comedy",
  cursor: { kind: "program", scheduleEntryId: "entry-2" },
  endsAt: 2_000,
};

/** Arranges a schedule whose one entry covers the boundary time 1_000. */
const coordinatorWith = (
  scheduleEntryId: string,
  endsAt: number,
): InMemoryTransitionCoordinator => {
  const coordinator = new InMemoryTransitionCoordinator(new FakeClock(1_000));
  coordinator.setSchedule("comedy", [
    { kind: "program", scheduleEntryId, startsAt: 0, endsAt },
  ]);
  return coordinator;
};

describe("TransitionCoordinator contract", () => {
  it("commits a candidate that is still current", async () => {
    const commit = vi.fn();
    const coordinator = coordinatorWith("entry-2", 2_000);

    await expect(
      coordinator.commitPreparedTransition(candidate, commit),
    ).resolves.toBe("committed");
    expect(commit).toHaveBeenCalledOnce();
  });

  it.each([
    ["end", "entry-2", 1_500],
    ["covering entry", "entry-3", 2_000],
  ])(
    "does not commit a candidate whose %s changed",
    async (_change, scheduleEntryId, endsAt) => {
      const commit = vi.fn();
      const coordinator = coordinatorWith(scheduleEntryId, endsAt);

      await expect(
        coordinator.commitPreparedTransition(candidate, commit),
      ).resolves.toBe("stale");
      expect(commit).not.toHaveBeenCalled();
    },
  );
});

describe("SignalError", () => {
  it("carries a provider-neutral failure code and safe details", () => {
    const error = new SignalError(
      "channel_disabled",
      "Channel comedy is disabled",
      { channelId: "comedy" },
    );

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("SignalError");
    expect(error.code).toBe("channel_disabled");
    expect(error.details).toEqual({ channelId: "comedy" });
  });
});
