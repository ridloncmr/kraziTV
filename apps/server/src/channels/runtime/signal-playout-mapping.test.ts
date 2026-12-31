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

  it("tells packaging a clip's kind, its show's canvas, and both loudness values, and nothing of the kind for a program", () => {
    const factsOf = (width: number, height: number) => ({
      video: {
        codec: "h264",
        width,
        height,
        sampleAspectRatio: null,
        fieldOrder: null,
        fieldOrderSource: null,
        frameRate: null,
      },
      audio: null,
    });
    const show = {
      sourceFacts: factsOf(1920, 1080),
      sourceHints: { interlaced: null, shape: "4:3", playSafe: false },
    } as const;
    const shared = {
      channelId: "channel_69",
      scheduleRevision: 7,
      scheduleEntryId: "entry_1",
      hasAudio: true,
      hasVideo: true,
      ...show,
      loudnessLufs: -27,
      createdAt: 0,
      updatedAt: 0,
    } as const;
    const result = toFollowingPlayoutResult(
      {
        channelId: "channel_69",
        scheduleRevision: 7,
        status: "selected",
        items: [
          {
            ...shared,
            type: "clip",
            clipKind: "commercial",
            position: 3,
            mediaItemId: "ad",
            mediaPath: "/media/ad.mkv",
            title: "Ad",
            sourceFacts: factsOf(640, 480),
            sourceHints: null,
            loudnessLufs: -14,
            show: { ...show, loudnessLufs: -27 },
            promo: null,
            startsAt: 1_000,
            endsAt: 31_000,
            durationMs: 30_000,
            startOffsetMs: 0,
          },
          {
            ...shared,
            type: "program",
            position: 4,
            mediaItemId: "show",
            mediaPath: "/media/show.mkv",
            title: "Show",
            startsAt: 31_000,
            endsAt: 91_000,
            durationMs: 600_000,
            startOffsetMs: 60_000,
          },
        ],
      },
      "UTC",
    );

    expect(result.items).toMatchObject([
      {
        position: 3,
        sourceFacts: factsOf(640, 480),
        sourceHints: null,
        loudnessLufs: -14,
        clip: {
          kind: "commercial",
          canvasSource: show,
          programLoudnessLufs: -27,
        },
      },
      {
        position: 4,
        ...show,
        loudnessLufs: -27,
        clip: null,
        startOffsetMs: 60_000,
      },
    ]);
  });
});
