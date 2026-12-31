import { SCHEDULE_HORIZON_MS } from "@krazitv/krazi-brain";
import { DEFAULT_BROADCAST_PROFILE } from "@krazitv/signal";
import { afterEach, describe, expect, it } from "vitest";

import { BroadcastProfileRepository } from "../../broadcast-profiles/broadcast-profile-repository.js";
import { savedProfileFixture } from "../../testing/broadcast-profile-fixtures.js";
import { FIXTURE_TIME } from "../../testing/catalog-fixtures.js";
import { PROBE_RESULT } from "../../testing/discovery-fixtures.js";
import { manualClock } from "../../testing/manual-clock.js";
import { sequentialIds } from "../../testing/record-sources.js";
import { recordingLog } from "../../testing/recording-log.js";
import {
  readOnlyScheduleState,
  seedScheduleScenario,
  type ScheduleScenarioOptions,
} from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { unwrittenCoverage } from "../../testing/unwritten-coverage.js";
import { PlayoutService } from "../../playout/playout-service.js";
import { ScheduleService } from "../../schedules/schedule-service.js";
import { ChannelRepository } from "../repository/channel-repository.js";
import { SignalPlayoutAdapter } from "./signal-playout-adapter.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const T0 = FIXTURE_TIME;
// Eight minutes into the second episode of a schedule anchored at T0.
const MID_SECOND = T0 + 30 * MINUTE;
const EPISODES = [22, 23, 24].map((minutes) => ({
  durationMs: minutes * MINUTE,
}));

// Three chronological episodes behind a real PlayoutService on a manual clock.
async function setup(scenario: Partial<ScheduleScenarioOptions> = {}) {
  const { db } = await openTestDatabase();
  const { channelId, itemIds } = await seedScheduleScenario(db, {
    items: EPISODES,
    source: "chronological",
    ...scenario,
  });
  const clock = manualClock(T0);
  const schedules = new ScheduleService(db, {
    now: clock.now,
    createId: sequentialIds("entry"),
  });
  const log = recordingLog();
  const channels = new ChannelRepository(db);
  const adapter = new SignalPlayoutAdapter(
    new PlayoutService(db, schedules),
    channels,
    log,
    "UTC",
  );
  return { db, channelId, itemIds, clock, channels, adapter, log };
}

describe("SignalPlayoutAdapter.getCurrent", () => {
  it("maps the current item and join offset onto the signal port", async () => {
    const { db, channelId, itemIds, adapter } = await setup();

    const result = await adapter.getCurrent(channelId, MID_SECOND);

    const { schedule_revision } = await readOnlyScheduleState(db);
    expect(result).toEqual({
      status: "current",
      channelId,
      scheduleRevision: schedule_revision,
      evaluatedAt: MID_SECOND,
      mediaOffsetMs: 8 * MINUTE,
      item: {
        kind: "program",
        channelId,
        scheduleEntryId: "entry-002",
        position: 0,
        scheduleRevision: schedule_revision,
        mediaItemId: itemIds[1],
        mediaPath: expect.any(String),
        hasAudio: expect.any(Boolean),
        hasVideo: true,
        sourceFacts: null,
        sourceHints: null,
        loudnessLufs: null,
        clip: null,
        title: expect.any(String),
        startsAt: T0 + 22 * MINUTE,
        endsAt: T0 + 45 * MINUTE,
        durationMs: 23 * MINUTE,
        startOffsetMs: 0,
      },
      broadcastProfile: DEFAULT_BROADCAST_PROFILE,
    });
  });

  it("carries the saved profile with the current item and never with following ones", async () => {
    const { db, channelId, adapter } = await setup();
    await new BroadcastProfileRepository(db).save(
      channelId,
      savedProfileFixture,
    );

    const current = await adapter.getCurrent(channelId, MID_SECOND);
    const following = await adapter.getFollowing(
      channelId,
      { kind: "program", scheduleEntryId: "entry-002", position: 0 },
      1,
    );

    expect(current).toMatchObject({ broadcastProfile: savedProfileFixture });
    expect(following).toMatchObject({ status: "selected" });
    expect(following).not.toHaveProperty("broadcastProfile");
    expect(following.items[0]).not.toHaveProperty("broadcastProfile");
  });

  it("tells packaging when the current item has no video stream", async () => {
    const { channelId, adapter } = await setup({
      items: [EPISODES[0], { ...EPISODES[1], hasVideo: false }, EPISODES[2]],
    });

    const result = await adapter.getCurrent(channelId, MID_SECOND);

    expect(result).toMatchObject({ item: { hasVideo: false } });
  });

  it("gives packaging the source facts and hints of the current and following items", async () => {
    const { video, audio } = PROBE_RESULT;
    const second = { video, audio };
    const third = { video: null, audio };
    const secondHints = { interlaced: true, shape: null, playSafe: false };
    const thirdHints = { interlaced: null, shape: null, playSafe: true };
    const { channelId, adapter } = await setup({
      items: [
        EPISODES[0],
        { ...EPISODES[1], sourceFacts: second, sourceHints: secondHints },
        { ...EPISODES[2], sourceFacts: third, sourceHints: thirdHints },
      ],
    });

    const current = await adapter.getCurrent(channelId, MID_SECOND);
    const following = await adapter.getFollowing(
      channelId,
      { kind: "program", scheduleEntryId: "entry-002", position: 0 },
      1,
    );

    expect(current).toMatchObject({
      item: { sourceFacts: second, sourceHints: secondHints },
    });
    expect(following).toMatchObject({
      items: [{ sourceFacts: third, sourceHints: thirdHints }],
    });
  });

  it("passes a schedule gap through with its revision", async () => {
    const { channelId, adapter } = await setup({ source: null });

    await expect(adapter.getCurrent(channelId, MID_SECOND)).resolves.toEqual({
      status: "no_current",
      channelId,
      scheduleRevision: 0,
      evaluatedAt: MID_SECOND,
      reason: "schedule_gap",
    });
  });

  it("passes unavailable media through with the covering entry ID", async () => {
    const { db, channelId, adapter } = await setup();
    await adapter.getCurrent(channelId, T0);
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "=", "item-002")
      .execute();

    await expect(
      adapter.getCurrent(channelId, MID_SECOND),
    ).resolves.toMatchObject({
      status: "no_current",
      reason: "media_unavailable",
      scheduleEntryId: "entry-002",
    });
  });

  it("throws channel_disabled for a channel disabled after authorization", async () => {
    const { channelId, adapter } = await setup({ enabled: false });

    await expect(adapter.getCurrent(channelId, MID_SECOND)).rejects.toThrow(
      expect.objectContaining({ code: "channel_disabled" }),
    );
  });

  it("throws channel_not_found for an unknown channel", async () => {
    const { adapter } = await setup();

    await expect(adapter.getCurrent("missing", MID_SECOND)).rejects.toThrow(
      expect.objectContaining({ code: "channel_not_found" }),
    );
  });

  it("throws playout_unavailable when coverage stays short after its retry", async () => {
    const { db, channelId, clock, channels, log } = await setup();
    const adapter = new SignalPlayoutAdapter(
      new PlayoutService(db, unwrittenCoverage(clock.now)),
      channels,
      log,
      "UTC",
    );

    await expect(adapter.getCurrent(channelId, MID_SECOND)).rejects.toThrow(
      expect.objectContaining({ code: "playout_unavailable" }),
    );
  });

  it("logs a gap repair through the bound server logger", async () => {
    const { channelId, clock, adapter, log } = await setup();
    await adapter.getCurrent(channelId, T0);
    // Past the materialized horizon, nothing covers now, so coverage repairs.
    const later = T0 + 3 * SCHEDULE_HORIZON_MS;
    clock.set(later);

    await adapter.getCurrent(channelId, later);

    expect(log.lines).toContainEqual(
      expect.objectContaining({
        level: "warn",
        fields: expect.objectContaining({ channelId }),
      }),
    );
  });
});

describe("SignalPlayoutAdapter.getFollowing", () => {
  it("maps the items selected after the cursor entry", async () => {
    const { channelId, adapter } = await setup();
    await adapter.getCurrent(channelId, T0);

    const result = await adapter.getFollowing(
      channelId,
      { kind: "program", scheduleEntryId: "entry-001", position: 0 },
      2,
    );

    expect(result).toMatchObject({
      status: "selected",
      channelId,
      items: [
        { scheduleEntryId: "entry-002", startsAt: T0 + 22 * MINUTE },
        { scheduleEntryId: "entry-003", startsAt: T0 + 45 * MINUTE },
      ],
    });
    expect(Object.keys(result.items[0] ?? {})).not.toContain("createdAt");
  });

  it("reports a cursor that regeneration deleted as stale", async () => {
    const { channelId, adapter } = await setup();
    await adapter.getCurrent(channelId, T0);

    await expect(
      adapter.getFollowing(
        channelId,
        { kind: "program", scheduleEntryId: "entry-gone", position: 0 },
        1,
      ),
    ).resolves.toMatchObject({ status: "stale_entry", items: [] });
  });

  it("throws channel_disabled for a disabled channel", async () => {
    const { channelId, adapter } = await setup({ enabled: false });

    await expect(
      adapter.getFollowing(
        channelId,
        { kind: "program", scheduleEntryId: "entry-001", position: 0 },
        1,
      ),
    ).rejects.toThrow(expect.objectContaining({ code: "channel_disabled" }));
  });
});

describe("SignalPlayoutAdapter.getChannelAuthorization", () => {
  it("authorizes an enabled channel", async () => {
    const { channelId, adapter } = await setup();

    await expect(adapter.getChannelAuthorization(channelId)).resolves.toEqual({
      status: "enabled",
      channelId,
    });
  });

  it("reports a disabled channel", async () => {
    const { channelId, adapter } = await setup({ enabled: false });

    await expect(adapter.getChannelAuthorization(channelId)).resolves.toEqual({
      status: "disabled",
      channelId,
    });
  });

  it("reports an unknown channel", async () => {
    const { adapter } = await setup();

    await expect(adapter.getChannelAuthorization("missing")).resolves.toEqual({
      status: "not_found",
      channelId: "missing",
    });
  });
});
