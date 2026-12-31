import { describe, expect, it } from "vitest";

import type { CurrentPlayoutResult, FollowingPlayoutResult } from "../index.js";
import { DEFAULT_BROADCAST_PROFILE } from "../krazi-morph/contracts.js";
import { FakePlayoutProvider } from "./fake-playout-provider.js";
import { selectedProgram } from "./selected-program.js";

const currentResult: CurrentPlayoutResult = {
  status: "current",
  broadcastProfile: DEFAULT_BROADCAST_PROFILE,
  channelId: "comedy",
  scheduleRevision: 4,
  evaluatedAt: 1_000,
  mediaOffsetMs: 250,
  item: selectedProgram({
    channelId: "comedy",
    scheduleRevision: 4,
    mediaPath: "/media/1.mkv",
    title: "Pilot",
    startsAt: 750,
    endsAt: 30_750,
    durationMs: 30_000,
  }),
};

const followingResult: FollowingPlayoutResult = {
  status: "selected",
  channelId: "comedy",
  scheduleRevision: 4,
  items: [],
};

describe("FakePlayoutProvider", () => {
  it("returns queued atomic projections and records calls", async () => {
    const provider = new FakePlayoutProvider();
    provider.enqueueCurrent(currentResult);
    provider.enqueueFollowing(followingResult);

    await expect(provider.getCurrent("comedy", 1_000)).resolves.toBe(
      currentResult,
    );
    await expect(
      provider.getFollowing(
        "comedy",
        { kind: "program", scheduleEntryId: "entry-1", position: 0 },
        2,
      ),
    ).resolves.toBe(followingResult);

    expect(provider.currentCalls).toEqual([
      { channelId: "comedy", atMs: 1_000 },
    ]);
    expect(provider.followingCalls).toEqual([
      {
        channelId: "comedy",
        after: { kind: "program", scheduleEntryId: "entry-1", position: 0 },
        count: 2,
      },
    ]);
  });

  it("holds a current lookup open until a queued promise settles", async () => {
    const provider = new FakePlayoutProvider();
    let release = (): void => {};
    provider.enqueueCurrent(
      new Promise<CurrentPlayoutResult>((resolve) => {
        release = () => resolve(currentResult);
      }),
    );
    provider.enqueueCurrent(currentResult);
    let settled = false;
    const first = provider.getCurrent("comedy", 1_000).then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await first;

    expect(settled).toBe(true);
    await expect(provider.getCurrent("comedy", 1_250)).resolves.toBe(
      currentResult,
    );
  });

  it("fails clearly when a test did not arrange a result", async () => {
    const provider = new FakePlayoutProvider();

    await expect(provider.getCurrent("comedy", 1_000)).rejects.toThrow(
      /no current playout result/i,
    );
  });

  it("answers from a timeline by the clock and by the cursor's position", async () => {
    const provider = new FakePlayoutProvider();
    const opening = selectedProgram();
    const clip = selectedProgram({
      position: 1,
      mediaItemId: "ad-1",
      startsAt: 10_000,
    });
    const resumed = selectedProgram({
      position: 2,
      startsAt: 20_000,
      durationMs: 20_000,
      startOffsetMs: 10_000,
    });
    provider.setTimeline([opening, clip, resumed]);
    const after = (position: number, count: number) =>
      provider.getFollowing(
        "channel-1",
        { kind: "program", scheduleEntryId: "entry-1", position },
        count,
      );

    await expect(
      provider.getCurrent("channel-1", 21_000),
    ).resolves.toMatchObject({ item: resumed, mediaOffsetMs: 11_000 });
    await expect(after(0, 1)).resolves.toMatchObject({ items: [clip] });
    await expect(after(0, 5)).resolves.toMatchObject({
      items: [clip, resumed],
    });
    await expect(after(2, 1)).resolves.toMatchObject({
      status: "selected",
      items: [],
    });
    await expect(after(3, 1)).resolves.toMatchObject({
      status: "stale_entry",
    });
  });
});
