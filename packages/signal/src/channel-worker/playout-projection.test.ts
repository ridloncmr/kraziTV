import { describe, expect, it } from "vitest";

import type {
  CurrentPlayoutResult,
  FollowingPlayoutResult,
  SelectedPlayoutItem,
} from "../playout/contracts.js";
import { DEFAULT_BROADCAST_PROFILE } from "../krazi-morph/contracts.js";
import {
  requireCurrent,
  selectContiguousFollowing,
  toAiringItem,
  toFollowingSignalItem,
  toSignalItem,
} from "./playout-projection.js";
import {
  selectedProgram,
  type SelectedProgram,
} from "../testing/selected-program.js";

const item = (
  scheduleRevision: number,
  overrides: Partial<SelectedProgram> = {},
): SelectedProgram =>
  selectedProgram({
    scheduleRevision,
    endsAt: 10_000,
    ...overrides,
  });

const current = (
  evaluatedAt: number,
  mediaOffsetMs: number,
  overrides: Partial<SelectedProgram> = {},
): Extract<CurrentPlayoutResult, { status: "current" }> => ({
  status: "current",
  broadcastProfile: DEFAULT_BROADCAST_PROFILE,
  channelId: "channel-1",
  scheduleRevision: 1,
  evaluatedAt,
  mediaOffsetMs,
  item: item(1, overrides),
});

describe("playout projection stream layout", () => {
  it("carries the media's layout, source facts, and source hints to packaging", () => {
    const layout: Partial<SelectedProgram> = {
      hasAudio: false,
      hasVideo: false,
      sourceFacts: {
        video: {
          codec: "mpeg2video",
          width: 720,
          height: 480,
          sampleAspectRatio: { num: 32, den: 27 },
          fieldOrder: "interlaced",
          fieldOrderSource: "detected",
          frameRate: { num: 30_000, den: 1_001 },
        },
        audio: { channels: 6, channelLayout: "5.1" },
      },
      sourceHints: { interlaced: false, shape: "4:3", playSafe: false },
    };

    expect(
      toSignalItem(current(4_000, 4_000, layout), "channel-1"),
    ).toMatchObject(layout);
    expect(
      toFollowingSignalItem(item(1, { startsAt: 10_000, ...layout })),
    ).toMatchObject(layout);
  });
});

describe("playout projection of a clip", () => {
  it("tells packaging how loud a clip and the show around it are, and nothing for a program", () => {
    const clip = {
      kind: "commercial",
      canvasSource: { sourceFacts: null, sourceHints: null },
      programLoudnessLufs: -27,
    } as const;
    const measured = { startsAt: 0, loudnessLufs: -14 };

    expect(toFollowingSignalItem(item(1, { ...measured, clip }))).toMatchObject(
      { clipLoudness: { ownLufs: -14, programLufs: -27 } },
    );
    expect(toFollowingSignalItem(item(1, measured))).toMatchObject({
      clipLoudness: null,
    });
  });

  it("tells packaging which show's canvas it airs on, and that a program has its own", () => {
    const canvasSource = {
      sourceFacts: null,
      sourceHints: { interlaced: null, shape: "4:3", playSafe: false },
    } as const;
    const clip: Partial<SelectedProgram> = {
      clip: { kind: "commercial", canvasSource, programLoudnessLufs: null },
    };

    expect(
      toSignalItem(current(4_000, 4_000, clip), "channel-1"),
    ).toMatchObject({ canvasSource, sourceHints: null });
    expect(
      toFollowingSignalItem(item(1, { startsAt: 0, ...clip })),
    ).toMatchObject({ canvasSource, sourceHints: null });
    expect(toFollowingSignalItem(item(1, { startsAt: 0 }))).toMatchObject({
      canvasSource: null,
    });
  });
});

describe("current playout projection timing", () => {
  it("plays the remaining airtime with no black tail when media covers it", () => {
    expect(
      toSignalItem(current(4_000, 4_000, { durationMs: 12_000 }), "channel-1"),
    ).toMatchObject({
      mediaOffsetMs: 4_000,
      playDurationMs: 6_000,
      blackTailMs: 0,
    });
  });

  it("clamps play to the remaining media and fills the rest with a black tail", () => {
    expect(
      toSignalItem(current(4_000, 4_000, { durationMs: 7_000 }), "channel-1"),
    ).toMatchObject({
      mediaOffsetMs: 4_000,
      playDurationMs: 3_000,
      blackTailMs: 3_000,
    });
  });

  it("rejects a current offset with no media left to play", () => {
    expect(() =>
      toSignalItem(current(4_000, 7_000, { durationMs: 7_000 }), "channel-1"),
    ).toThrowError(
      expect.objectContaining({
        code: "invalid_playout_item",
        details: { channelId: "channel-1", reason: "invalid_current_timing" },
      }),
    );
  });
});

describe("a segment after a break", () => {
  // Resumes 60 s into its show, for ten seconds of the hour it lasts.
  const segment = { durationMs: 3_600_000, startOffsetMs: 60_000 };

  it("tells packaging where it begins when joined past there", () => {
    expect(
      toSignalItem(current(2_000, 62_000, segment), "channel-1"),
    ).toMatchObject({
      startOffsetMs: 60_000,
      mediaOffsetMs: 62_000,
      playDurationMs: 8_000,
      blackTailMs: 0,
    });
  });

  it("is refused when joined before it begins", () => {
    expect(() =>
      toSignalItem(current(2_000, 59_999, segment), "channel-1"),
    ).toThrow(expect.objectContaining({ code: "invalid_playout_item" }));
  });
});

describe("whether an item stops partway through its media", () => {
  const show = { startsAt: 0, endsAt: 10_000, durationMs: 60_000 };

  it.each([
    { what: "a part before a break", overrides: show, stops: true },
    {
      what: "a show's last part",
      overrides: { ...show, startOffsetMs: 50_000 },
      stops: false,
    },
    {
      what: "a whole program",
      overrides: { ...show, durationMs: 10_000 },
      stops: false,
    },
    {
      what: "a program shorter than its airtime",
      overrides: { ...show, durationMs: 9_000 },
      stops: false,
    },
  ])("says $stops of $what", ({ overrides, stops }) => {
    expect(toFollowingSignalItem(item(1, overrides))).toMatchObject({
      stopsMidMedia: stops,
    });
  });

  it("answers the same for a viewer who joins partway", () => {
    expect(
      toSignalItem(current(4_000, 4_000, { durationMs: 12_000 }), "channel-1"),
    ).toMatchObject({ stopsMidMedia: true });
    expect(
      toSignalItem(current(4_000, 4_000, { durationMs: 10_000 }), "channel-1"),
    ).toMatchObject({ stopsMidMedia: false });
  });
});

describe("following playout projection timing", () => {
  it("plays the full airtime with no black tail when media covers it", () => {
    expect(
      toFollowingSignalItem(
        item(1, { startsAt: 10_000, endsAt: 20_000, durationMs: 15_000 }),
      ),
    ).toMatchObject({
      mediaOffsetMs: 0,
      playDurationMs: 10_000,
      blackTailMs: 0,
    });
  });

  it("clamps media shorter than its airtime and fills the rest with a black tail", () => {
    expect(
      toFollowingSignalItem(
        item(1, { startsAt: 10_000, endsAt: 20_000, durationMs: 4_000 }),
      ),
    ).toMatchObject({
      mediaOffsetMs: 0,
      playDurationMs: 4_000,
      blackTailMs: 6_000,
    });
  });

  it("treats a following item with no media left to play as unselectable", () => {
    const result: FollowingPlayoutResult = {
      status: "selected",
      channelId: "channel-1",
      scheduleRevision: 1,
      items: [item(1, { durationMs: 2_000, startOffsetMs: 2_000 })],
    };

    expect(selectContiguousFollowing(result, "channel-1", 0)).toBeUndefined();
  });
});

describe("playout projection revision validation", () => {
  it("rejects a current item from a different schedule revision", () => {
    const result: CurrentPlayoutResult = {
      status: "current",
      broadcastProfile: DEFAULT_BROADCAST_PROFILE,
      channelId: "channel-1",
      scheduleRevision: 8,
      evaluatedAt: 1_000,
      mediaOffsetMs: 1_000,
      item: item(7),
    };

    expect(() => requireCurrent(result, "channel-1")).toThrowError(
      expect.objectContaining({
        code: "invalid_playout_item",
        details: {
          channelId: "channel-1",
          reason: "schedule_revision_mismatch",
        },
      }),
    );
  });

  it("treats a following item from a different schedule revision as stale", () => {
    const result: FollowingPlayoutResult = {
      status: "selected",
      channelId: "channel-1",
      scheduleRevision: 8,
      items: [item(7)],
    };

    expect(selectContiguousFollowing(result, "channel-1", 0)).toBeUndefined();
  });
});

describe("planned off-air projection", () => {
  type SelectedOffAir = Extract<SelectedPlayoutItem, { kind: "off_air" }>;
  const offAir = (overrides: Partial<SelectedOffAir> = {}): SelectedOffAir => ({
    kind: "off_air",
    channelId: "channel-1",
    scheduleRevision: 1,
    startsAt: 10_000,
    endsAt: 15_000,
    message: "Programming resumes at 8:00 PM",
    ...overrides,
  });
  const tunedAt = (
    evaluatedAt: number,
    overrides: Partial<SelectedOffAir> = {},
  ): Extract<CurrentPlayoutResult, { status: "current" }> => ({
    status: "current",
    broadcastProfile: DEFAULT_BROADCAST_PROFILE,
    channelId: "channel-1",
    scheduleRevision: 1,
    evaluatedAt,
    mediaOffsetMs: evaluatedAt - 10_000,
    item: offAir(overrides),
  });
  const selected = (item: SelectedPlayoutItem): FollowingPlayoutResult => ({
    status: "selected",
    channelId: "channel-1",
    scheduleRevision: 1,
    items: [item],
  });

  it("names a program by its position in its entry and off-air time by its end", () => {
    expect(
      toAiringItem(item(1, { position: 2, startOffsetMs: 4_000 })),
    ).toEqual({
      cursor: { kind: "program", scheduleEntryId: "entry-1", position: 2 },
      startsAt: 0,
      endsAt: 10_000,
      content: { mediaItemId: "media-1", startOffsetMs: 4_000 },
    });
    expect(toAiringItem(offAir())).toEqual({
      cursor: { kind: "off_air", endsAt: 15_000 },
      startsAt: 10_000,
      endsAt: 15_000,
      content: null,
    });
  });

  it("packages off-air time joined mid-way for only its remaining airtime", () => {
    expect(toSignalItem(tunedAt(12_000), "channel-1")).toEqual({
      kind: "off_air",
      channelId: "channel-1",
      message: "Programming resumes at 8:00 PM",
      startsAt: 10_000,
      airtimeMs: 3_000,
    });
    expect(toFollowingSignalItem(offAir())).toMatchObject({ airtimeMs: 5_000 });
  });

  it.each([
    { name: "at its end", current: tunedAt(15_000) },
    { name: "before its start", current: tunedAt(9_000) },
    { name: "with no message", current: tunedAt(12_000, { message: "" }) },
  ])("refuses off-air time joined $name", ({ current }) => {
    expect(() => toSignalItem(current, "channel-1")).toThrow(
      expect.objectContaining({ code: "invalid_playout_item" }),
    );
  });

  it("accepts following off-air time only when it starts at the boundary and has airtime", () => {
    expect(
      selectContiguousFollowing(selected(offAir()), "channel-1", 10_000),
    ).toEqual(offAir());
    expect(
      selectContiguousFollowing(selected(offAir()), "channel-1", 9_000),
    ).toBeUndefined();
    expect(
      selectContiguousFollowing(
        selected(offAir({ endsAt: 10_000 })),
        "channel-1",
        10_000,
      ),
    ).toBeUndefined();
  });
});
