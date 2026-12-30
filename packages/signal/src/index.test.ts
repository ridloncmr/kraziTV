import { describe, expect, it, vi } from "vitest";

import { SignalError, type TransitionCandidate } from "./index.js";
import { FakeClock } from "./testing/fake-clock.js";
import { InMemoryTransitionCoordinator } from "./testing/in-memory-transition-coordinator.js";
import {
  selectedProgram,
  type SelectedProgram,
} from "./testing/selected-program.js";

const candidate: TransitionCandidate = {
  channelId: "comedy",
  cursor: { kind: "program", scheduleEntryId: "entry-2", position: 1 },
  startsAt: 0,
  endsAt: 2_000,
  content: { mediaItemId: "ad-1", startOffsetMs: 0 },
};

/** Arranges a schedule whose one item covers the boundary time 1_000. */
const coordinatorWith = (
  overrides: Partial<SelectedProgram> = {},
): InMemoryTransitionCoordinator => {
  const coordinator = new InMemoryTransitionCoordinator(new FakeClock(1_000));
  coordinator.setSchedule("comedy", [
    selectedProgram({
      scheduleEntryId: "entry-2",
      position: 1,
      mediaItemId: "ad-1",
      endsAt: 2_000,
      ...overrides,
    }),
  ]);
  return coordinator;
};

describe("TransitionCoordinator contract", () => {
  it("commits a candidate that is still current", async () => {
    const commit = vi.fn();
    const coordinator = coordinatorWith();

    await expect(
      coordinator.commitPreparedTransition(candidate, commit),
    ).resolves.toBe("committed");
    expect(commit).toHaveBeenCalledOnce();
  });

  it.each<[string, Partial<SelectedProgram>]>([
    ["end", { endsAt: 1_500 }],
    ["start", { startsAt: 500 }],
    ["entry", { scheduleEntryId: "entry-3" }],
    ["position", { position: 2 }],
    ["file", { mediaItemId: "ad-2" }],
    ["offset", { startOffsetMs: 5_000 }],
  ])(
    "does not commit a candidate whose %s changed",
    async (_change, overrides) => {
      const commit = vi.fn();
      const coordinator = coordinatorWith(overrides);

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
