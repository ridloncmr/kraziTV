import { describe, expect, it } from "vitest";

import { toFollowingPlayoutResult } from "./signal-playout-mapping.js";

describe("toFollowingPlayoutResult", () => {
  it("gives a held promo a path nothing can be read at, so the stand-in airs", () => {
    const result = toFollowingPlayoutResult(
      {
        channelId: "channel_69",
        scheduleRevision: 7,
        status: "selected",
        items: [
          {
            type: "clip",
            clipKind: "promo",
            channelId: "channel_69",
            scheduleRevision: 7,
            scheduleEntryId: "entry_1",
            position: 1,
            mediaItemId: null,
            mediaPath: null,
            title: "Promo",
            hasAudio: true,
            hasVideo: true,
            sourceFacts: null,
            sourceHints: null,
            loudnessLufs: null,
            show: { sourceFacts: null, sourceHints: null, loudnessLufs: null },
            promo: null,
            startsAt: 1_000,
            endsAt: 16_000,
            durationMs: 15_000,
            startOffsetMs: 0,
            createdAt: 0,
            updatedAt: 0,
          },
        ],
      },
      "UTC",
    );

    expect(result.items).toMatchObject([
      { mediaItemId: "", mediaPath: "", startsAt: 1_000, endsAt: 16_000 },
    ]);
  });
});
