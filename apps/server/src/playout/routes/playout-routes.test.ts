import { SCHEDULE_HORIZON_MS } from "@krazitv/krazi-brain";
import type { EncoderState, RunningBroadcast } from "@krazitv/signal";
import { afterEach, describe, expect, it } from "vitest";

import { SCHEDULE_REQUEST_LIMIT_MS } from "../../schedules/schedule-coverage.js";
import { ScheduleService } from "../../schedules/schedule-service.js";
import { iso, send, windowUrl } from "../../testing/api-requests.js";
import { FIXTURE_TIME } from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { ControlledChannelStreams } from "../../testing/controlled-channel-streams.js";
import {
  encoderStateOver,
  vaapiCheckResult,
} from "../../testing/encoder-states.js";
import { PROBE_RESULT } from "../../testing/discovery-fixtures.js";
import { holdWriteAuthority } from "../../testing/hold-write-authority.js";
import { manualClock } from "../../testing/manual-clock.js";
import { ManualTimers } from "../../testing/manual-timers.js";
import { sequentialIds } from "../../testing/record-sources.js";
import {
  readOnlyScheduleState,
  readScheduleEntries,
  seedScheduleScenario,
} from "../../testing/schedule-fixtures.js";
import { SCRIPTED_PLAN } from "../../testing/scripted-signal-packager.js";
import { startScheduleScenarioServer } from "../../testing/schedule-server.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
  startTestServer,
} from "../../testing/test-environment.js";
import { unwrittenCoverage } from "../../testing/unwritten-coverage.js";
import { VideoEncoderService } from "../../video-encoder/video-encoder-service.js";
import { PlayoutService } from "../playout-service.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = FIXTURE_TIME;
// Eight minutes into the second episode of a schedule anchored at T0.
const MID_SECOND = T0 + 30 * MINUTE;
const EPISODES = [22, 23, 24].map((minutes) => ({
  durationMs: minutes * MINUTE,
}));
// The channel seedScheduleScenario writes.
const CHANNEL_ID = channelFixture.id;
const NOW_URL = `/channels/${CHANNEL_ID}/now`;
const PLAYOUT_URL = `/channels/${CHANNEL_ID}/playout`;

// Boots a server whose playout coverage writes never land, then moves past
// everything startup covered, so every playout read finds coverage still short
// after its one retry.
async function startServerWithUnwrittenCoverage() {
  const clock = manualClock(T0);
  const { server } = await startTestServer({
    seed: async (db) => {
      await seedScheduleScenario(db, {
        items: EPISODES,
        source: "chronological",
      });
    },
    overrides: (db) => ({
      schedules: new ScheduleService(db, { now: clock.now }),
      playout: new PlayoutService(db, unwrittenCoverage(clock.now)),
    }),
  });
  await server.ready();
  clock.advance(SCHEDULE_HORIZON_MS + DAY);
  return server;
}

describe("GET /channels/:id/now", () => {
  it("returns the current item with its join offset and the next item", async () => {
    const { server, db, clock } = await startScheduleScenarioServer();
    clock.set(MID_SECOND);

    const { status, body } = await send(server, "GET", NOW_URL);

    const { schedule_revision } = await readOnlyScheduleState(db);
    expect(status).toBe(200);
    expect(body).toEqual({
      channelId: CHANNEL_ID,
      scheduleRevision: schedule_revision,
      evaluatedAt: iso(MID_SECOND),
      currentItem: {
        type: "program",
        scheduleEntryId: "entry-002",
        mediaItemId: "item-002",
        title: "Item 2",
        startsAt: iso(T0 + 22 * MINUTE),
        endsAt: iso(T0 + 45 * MINUTE),
        durationMs: 23 * MINUTE,
        startOffsetMs: 0,
        offsetMs: 8 * MINUTE,
        createdAt: iso(T0),
        updatedAt: iso(T0),
      },
      nextItem: {
        type: "program",
        scheduleEntryId: "entry-003",
        mediaItemId: "item-003",
        title: "Item 3",
        startsAt: iso(T0 + 45 * MINUTE),
        endsAt: iso(T0 + 69 * MINUTE),
        durationMs: 24 * MINUTE,
        startOffsetMs: 0,
        createdAt: iso(T0),
        updatedAt: iso(T0),
      },
      program: {
        title: "Item 2",
        startsAt: iso(T0 + 22 * MINUTE),
        endsAt: iso(T0 + 45 * MINUTE),
        returnsAt: null,
      },
      nextProgram: {
        type: "program",
        scheduleEntryId: "entry-003",
        mediaItemId: "item-003",
        title: "Item 3",
        startsAt: iso(T0 + 45 * MINUTE),
        endsAt: iso(T0 + 69 * MINUTE),
        durationMs: 24 * MINUTE,
        startOffsetMs: 0,
        createdAt: iso(T0),
        updatedAt: iso(T0),
      },
      broadcast: null,
    });
  });

  it("evaluates a given instant deterministically", async () => {
    const { server, clock } = await startScheduleScenarioServer();
    const url = `${NOW_URL}?at=${iso(MID_SECOND)}`;

    const first = await send(server, "GET", url);
    clock.advance(5 * MINUTE);
    const second = await send(server, "GET", url);

    expect(first.status).toBe(200);
    expect(first.body.evaluatedAt).toBe(iso(MID_SECOND));
    expect(first.body.currentItem.offsetMs).toBe(8 * MINUTE);
    // The moved clock slides the horizon, so only the revision may differ.
    expect(second.body).toEqual({
      ...first.body,
      scheduleRevision: expect.any(Number),
    });
  });

  it("extends a channel whose coverage has lapsed, then answers at the new revision", async () => {
    const { server, db, clock } = await startScheduleScenarioServer();
    const later = T0 + SCHEDULE_HORIZON_MS + DAY;
    clock.set(later);

    const { status, body } = await send(server, "GET", NOW_URL);

    const state = await readOnlyScheduleState(db);
    expect(status).toBe(200);
    expect(state.schedule_revision).toBe(2);
    expect(state.last_generated_through).toBeGreaterThanOrEqual(
      later + SCHEDULE_HORIZON_MS,
    );
    expect(body.scheduleRevision).toBe(2);
    expect(body.evaluatedAt).toBe(iso(later));
  });

  it("reports a schedule gap at revision 0 for an unschedulable channel with no entries", async () => {
    const { server } = await startScheduleScenarioServer({ source: null });

    await expect(send(server, "GET", NOW_URL)).resolves.toEqual({
      status: 200,
      body: {
        channelId: CHANNEL_ID,
        scheduleRevision: 0,
        evaluatedAt: iso(T0),
        currentItem: null,
        nextItem: null,
        program: null,
        nextProgram: null,
        reason: "schedule_gap",
        broadcast: null,
      },
    });
  });

  it("still returns the airing item once the channel becomes unschedulable", async () => {
    const { server, db, clock } = await startScheduleScenarioServer();
    await send(server, "GET", NOW_URL);
    await db.deleteFrom("programming_blocks").execute();
    clock.set(MID_SECOND);

    const { status, body } = await send(server, "GET", NOW_URL);

    expect(status).toBe(200);
    expect(body.currentItem.scheduleEntryId).toBe("entry-002");
  });

  it("reports unavailable media with its entry and leaves the schedule untouched", async () => {
    const { server, db } = await startScheduleScenarioServer();
    await send(server, "GET", NOW_URL);
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "=", "item-002")
      .execute();
    const before = await readScheduleEntries(db, CHANNEL_ID);

    const { status, body } = await send(
      server,
      "GET",
      `${NOW_URL}?at=${iso(MID_SECOND)}`,
    );

    expect(status).toBe(200);
    expect(body).toEqual({
      channelId: CHANNEL_ID,
      scheduleRevision: 1,
      evaluatedAt: iso(MID_SECOND),
      currentItem: null,
      nextItem: null,
      program: null,
      nextProgram: null,
      reason: "media_unavailable",
      scheduleEntryId: "entry-002",
      broadcast: null,
    });
    await expect(readScheduleEntries(db, CHANNEL_ID)).resolves.toEqual(before);
  });

  it("rejects a disabled channel", async () => {
    const { server } = await startScheduleScenarioServer({ enabled: false });

    const { status, body } = await send(server, "GET", NOW_URL);

    expect(status).toBe(409);
    expect(body.error.code).toBe("channel_disabled");
  });

  it("reports an unknown channel", async () => {
    const { server } = await startScheduleScenarioServer();

    const { status, body } = await send(server, "GET", "/channels/missing/now");

    expect(status).toBe(404);
    expect(body.error.code).toBe("channel_not_found");
  });

  it.each([
    ["an instant with an offset", "2024-01-01T02:00:00%2B02:00"],
    ["an instant without a zone", "2024-01-01T00:00:00"],
    ["a non-instant", "soon"],
  ])("rejects %s", async (_, at) => {
    const { server } = await startScheduleScenarioServer();

    const { status, body } = await send(server, "GET", `${NOW_URL}?at=${at}`);

    expect(status).toBe(400);
    expect(body.error.code).toBe("invalid_request");
  });

  it("rejects an instant past the request limit without generating", async () => {
    const { server, db } = await startScheduleScenarioServer();
    const before = await readScheduleEntries(db, CHANNEL_ID);

    const { status, body } = await send(
      server,
      "GET",
      `${NOW_URL}?at=${iso(T0 + SCHEDULE_REQUEST_LIMIT_MS + 1)}`,
    );

    expect(status).toBe(400);
    expect(body.error).toMatchObject({
      code: "invalid_request",
      message: `at must not be after ${iso(T0 + SCHEDULE_REQUEST_LIMIT_MS)}`,
      // Names the field as a body failure would, so the web app can word it.
      fields: [{ path: "at", code: "too_big" }],
      latestThrough: iso(T0 + SCHEDULE_REQUEST_LIMIT_MS),
    });
    await expect(readScheduleEntries(db, CHANNEL_ID)).resolves.toEqual(before);
  });

  it("answers 503 retryable when coverage is still short after the retry", async () => {
    const server = await startServerWithUnwrittenCoverage();

    const { status, body } = await send(server, "GET", NOW_URL);

    expect(status).toBe(503);
    expect(body.error).toMatchObject({
      code: "schedule_busy",
      retryable: true,
    });
  });

  it("answers 503 retryable when coverage has lapsed and the writer is busy, and 200 while what airs is stored", async () => {
    const { server, clock, dataDirectory } =
      await startScheduleScenarioServer();
    const covered = `${NOW_URL}?at=${iso(MID_SECOND)}`;
    await send(server, "GET", covered);
    const other = await openTestDatabase(dataDirectory);
    const holder = await holdWriteAuthority(other.db);
    try {
      const read = await send(server, "GET", covered);
      // A day later the horizon falls short, but what airs is stored.
      clock.advance(DAY);
      const short = await send(server, "GET", NOW_URL);
      // Past the end of coverage, answering needs a write.
      clock.advance(SCHEDULE_HORIZON_MS);
      const lapsed = await send(server, "GET", NOW_URL);

      expect(read.status).toBe(200);
      expect(short.status).toBe(200);
      expect(lapsed.status).toBe(503);
      expect(lapsed.body.error).toMatchObject({
        code: "schedule_busy",
        retryable: true,
      });
    } finally {
      await holder.release();
    }
  });
});

describe("extensions after a lookup", () => {
  it("stops them when the server closes", async () => {
    const clock = manualClock(T0);
    const timers = new ManualTimers();
    const { server } = await startTestServer({
      seed: async (db) => {
        await seedScheduleScenario(db, {
          items: EPISODES,
          source: "chronological",
        });
      },
      overrides: (db) => {
        const schedules = new ScheduleService(db, { now: clock.now });
        return {
          schedules,
          playout: new PlayoutService(db, schedules, { timers }),
        };
      },
    });
    await server.ready();
    clock.advance(DAY);
    await send(server, "GET", NOW_URL);
    expect(timers.delays).toHaveLength(1);

    await server.close();

    expect(timers.delays).toEqual([]);
  });
});

const ENCODER_URL = "/settings/video-encoder";
const AIRING_PROGRAM: RunningBroadcast = {
  item: {
    kind: "program",
    scheduleEntryId: "entry-002",
    mediaItemId: "item-002",
    startsAt: T0 + 22 * MINUTE,
    sourceFacts: { video: PROBE_RESULT.video, audio: PROBE_RESULT.audio },
  },
  plan: SCRIPTED_PLAN,
  standIn: null,
};

// Boots a server mid-episode whose runtime the test scripts. `duringRead`
// runs inside every schedule read, as a boundary the runtime crosses would.
async function startBroadcastServer({
  duringRead,
  encoderState = encoderStateOver(),
}: {
  duringRead?: (streams: ControlledChannelStreams) => void;
  encoderState?: EncoderState;
} = {}) {
  const clock = manualClock(T0);
  const streams = new ControlledChannelStreams();
  const { server } = await startTestServer({
    seed: async (db) => {
      await seedScheduleScenario(db, {
        items: EPISODES,
        source: "chronological",
      });
    },
    overrides: (db) => {
      const schedules = new ScheduleService(db, {
        now: clock.now,
        createId: sequentialIds("entry"),
      });
      return {
        schedules,
        playout: new PlayoutService(db, schedules, {
          afterRevisionRead: () => duringRead?.(streams),
        }),
        channelStreams: streams,
        videoEncoder: new VideoEncoderService(db, encoderState),
      };
    },
  });
  await server.ready();
  clock.set(MID_SECOND);
  return { server, streams };
}

describe("broadcast in GET /channels/:id/now", () => {
  it("reports the program on the air with its facts, plan, and encoder state", async () => {
    const { server, streams } = await startBroadcastServer();
    streams.broadcasts.set(CHANNEL_ID, AIRING_PROGRAM);

    const { status, body } = await send(server, "GET", NOW_URL);

    expect(status).toBe(200);
    expect(body.currentItem.scheduleEntryId).toBe("entry-002");
    const { kind: type, startsAt, ...item } = AIRING_PROGRAM.item;
    expect(body.broadcast).toEqual({
      item: { ...item, type, startsAt: iso(startsAt) },
      plan: AIRING_PROGRAM.plan,
      standIn: null,
      encoder: (await send(server, "GET", ENCODER_URL)).body,
    });
  });

  it("names off-air time by its start alone", async () => {
    const { server, streams } = await startBroadcastServer();
    streams.broadcasts.set(CHANNEL_ID, {
      ...AIRING_PROGRAM,
      item: { kind: "off_air", startsAt: T0 },
    });

    const { body } = await send(server, "GET", NOW_URL);

    expect(body.broadcast.item).toEqual({ type: "off_air", startsAt: iso(T0) });
  });

  it("is null for a channel without a worker while another airs", async () => {
    const { server, streams } = await startBroadcastServer();
    streams.broadcasts.set("another-channel", AIRING_PROGRAM);

    const { body } = await send(server, "GET", NOW_URL);

    expect(body.broadcast).toBeNull();
  });

  it("is null whenever `at` is given, even for the present", async () => {
    const { server, streams } = await startBroadcastServer();
    streams.broadcasts.set(CHANNEL_ID, AIRING_PROGRAM);

    const { status, body } = await send(
      server,
      "GET",
      `${NOW_URL}?at=${iso(MID_SECOND)}`,
    );

    expect(status).toBe(200);
    expect(body.currentItem.scheduleEntryId).toBe("entry-002");
    expect(body.broadcast).toBeNull();
  });

  it("says why a stand-in airs, still naming the item it covers", async () => {
    const { server, streams } = await startBroadcastServer();
    const standIn = {
      code: "packaging_failed",
      reason: "output_stalled",
    } as const;
    streams.broadcasts.set(CHANNEL_ID, { ...AIRING_PROGRAM, standIn });

    const { body } = await send(server, "GET", NOW_URL);

    expect(body.broadcast).toMatchObject({
      item: { scheduleEntryId: "entry-002" },
      standIn,
    });
  });

  it("reports hardware disabled after repeated failures", async () => {
    const encoderState = encoderStateOver(() =>
      Promise.resolve(vaapiCheckResult),
    );
    await encoderState.check();
    const { server, streams } = await startBroadcastServer({ encoderState });
    streams.broadcasts.set(CHANNEL_ID, AIRING_PROGRAM);
    for (let retry = 0; retry < 3; retry += 1) {
      encoderState.recordSoftwareRetryReady();
    }

    const { body } = await send(server, "GET", NOW_URL);

    expect(body.broadcast.encoder).toMatchObject({
      active: null,
      disabledAfterFailure: true,
    });
    expect(body.broadcast.encoder).toEqual(
      (await send(server, "GET", ENCODER_URL)).body,
    );
  });

  it("names the runtime's own item when it crosses a boundary during the schedule read", async () => {
    const { server, streams } = await startBroadcastServer({
      duringRead: (running) =>
        running.broadcasts.set(CHANNEL_ID, {
          ...AIRING_PROGRAM,
          item: {
            kind: "program",
            scheduleEntryId: "entry-003",
            mediaItemId: "item-003",
            startsAt: T0 + 45 * MINUTE,
            sourceFacts: null,
          },
        }),
    });
    streams.broadcasts.set(CHANNEL_ID, AIRING_PROGRAM);

    const { body } = await send(server, "GET", NOW_URL);

    expect(body.currentItem.scheduleEntryId).toBe("entry-002");
    expect(body.broadcast.item).toEqual({
      type: "program",
      scheduleEntryId: "entry-003",
      mediaItemId: "item-003",
      startsAt: iso(T0 + 45 * MINUTE),
      sourceFacts: null,
    });
  });

  it("is null when the worker stops during the schedule read", async () => {
    const { server, streams } = await startBroadcastServer({
      duringRead: (running) => running.broadcasts.clear(),
    });
    streams.broadcasts.set(CHANNEL_ID, AIRING_PROGRAM);

    const { status, body } = await send(server, "GET", NOW_URL);

    expect(status).toBe(200);
    expect(body.broadcast).toBeNull();
  });
});

describe("GET /channels/:id/playout", () => {
  it("returns the playable items overlapping the window in the public shape", async () => {
    const { server, db } = await startScheduleScenarioServer();

    const { status, body } = await send(
      server,
      "GET",
      windowUrl(PLAYOUT_URL, T0 + 10 * MINUTE, T0 + 30 * MINUTE),
    );

    const { schedule_revision } = await readOnlyScheduleState(db);
    expect(status).toBe(200);
    expect(body).toEqual({
      channelId: CHANNEL_ID,
      scheduleRevision: schedule_revision,
      items: [
        {
          type: "program",
          scheduleEntryId: "entry-001",
          mediaItemId: "item-001",
          title: "Item 1",
          startsAt: iso(T0),
          endsAt: iso(T0 + 22 * MINUTE),
          durationMs: 22 * MINUTE,
          startOffsetMs: 0,
          createdAt: iso(T0),
          updatedAt: iso(T0),
        },
        {
          type: "program",
          scheduleEntryId: "entry-002",
          mediaItemId: "item-002",
          title: "Item 2",
          startsAt: iso(T0 + 22 * MINUTE),
          endsAt: iso(T0 + 45 * MINUTE),
          durationMs: 23 * MINUTE,
          startOffsetMs: 0,
          createdAt: iso(T0),
          updatedAt: iso(T0),
        },
      ],
    });
  });

  it("returns identical items where two windows overlap", async () => {
    const { server } = await startScheduleScenarioServer();
    const read = async (start: number, end: number) =>
      (
        await send(server, "GET", windowUrl(PLAYOUT_URL, start, end))
      ).body.items.filter(
        (item: { startsAt: string; endsAt: string }) =>
          item.startsAt < iso(T0 + 18 * HOUR) &&
          item.endsAt > iso(T0 + 15 * HOUR),
      );

    const early = await read(T0 + 12 * HOUR, T0 + 18 * HOUR);
    const late = await read(T0 + 15 * HOUR, T0 + 21 * HOUR);

    expect(early.length).toBeGreaterThan(0);
    expect(early).toEqual(late);
  });

  it("omits an unplayable entry that the same window's schedule still lists", async () => {
    const { server, db } = await startScheduleScenarioServer();
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "=", "item-002")
      .execute();
    const end = T0 + 69 * MINUTE;

    const playout = await send(server, "GET", windowUrl(PLAYOUT_URL, T0, end));
    const schedule = await send(
      server,
      "GET",
      windowUrl(`/channels/${CHANNEL_ID}/schedule`, T0, end),
    );

    expect(playout.status).toBe(200);
    expect(
      playout.body.items.map(
        (item: { scheduleEntryId: string }) => item.scheduleEntryId,
      ),
    ).toEqual(["entry-001", "entry-003"]);
    expect(
      schedule.body.entries.map((entry: { id: string }) => entry.id),
    ).toEqual(["entry-001", "entry-002", "entry-003"]);
  });

  it("returns 200 with no items for an unschedulable channel with no entries", async () => {
    const { server } = await startScheduleScenarioServer({ source: null });

    await expect(
      send(server, "GET", windowUrl(PLAYOUT_URL, T0, T0 + HOUR)),
    ).resolves.toEqual({
      status: 200,
      body: { channelId: CHANNEL_ID, scheduleRevision: 0, items: [] },
    });
  });

  it("rejects a disabled channel", async () => {
    const { server } = await startScheduleScenarioServer({ enabled: false });

    const { status, body } = await send(
      server,
      "GET",
      windowUrl(PLAYOUT_URL, T0, T0 + HOUR),
    );

    expect(status).toBe(409);
    expect(body.error.code).toBe("channel_disabled");
  });

  it("reports an unknown channel", async () => {
    const { server } = await startScheduleScenarioServer();

    const { status, body } = await send(
      server,
      "GET",
      windowUrl("/channels/missing/playout", T0, T0 + HOUR),
    );

    expect(status).toBe(404);
    expect(body.error.code).toBe("channel_not_found");
  });

  it.each([
    ["a reversed window", windowUrl(PLAYOUT_URL, T0 + HOUR, T0)],
    ["an empty window", windowUrl(PLAYOUT_URL, T0, T0)],
    [
      "a window longer than 7 days",
      windowUrl(PLAYOUT_URL, T0, T0 + SCHEDULE_REQUEST_LIMIT_MS + 1),
    ],
    [
      "an instant with an offset",
      `${PLAYOUT_URL}?start=2024-01-01T02:00:00%2B02:00&end=${iso(T0 + HOUR)}`,
    ],
    [
      "an instant without a zone",
      `${PLAYOUT_URL}?start=2024-01-01T00:00:00&end=${iso(T0 + HOUR)}`,
    ],
    ["a missing end", `${PLAYOUT_URL}?start=${iso(T0)}`],
  ])("rejects %s", async (_, url) => {
    const { server, db } = await startScheduleScenarioServer();
    const before = await readScheduleEntries(db, CHANNEL_ID);

    const { status, body } = await send(server, "GET", url);

    expect(status).toBe(400);
    expect(body.error.code).toBe("invalid_request");
    await expect(readScheduleEntries(db, CHANNEL_ID)).resolves.toEqual(before);
  });

  it("covers a 7-day window through its end, past the horizon", async () => {
    const { server } = await startScheduleScenarioServer();
    const end = T0 + SCHEDULE_REQUEST_LIMIT_MS;

    const { status, body } = await send(
      server,
      "GET",
      windowUrl(PLAYOUT_URL, T0, end),
    );

    expect(status).toBe(200);
    expect(body.items.at(-1).endsAt >= iso(end)).toBe(true);
  });

  it("rejects a window ending past the request limit without generating", async () => {
    const { server, db } = await startScheduleScenarioServer();
    const end = T0 + SCHEDULE_REQUEST_LIMIT_MS + 1;
    const before = await readScheduleEntries(db, CHANNEL_ID);

    const { status, body } = await send(
      server,
      "GET",
      windowUrl(PLAYOUT_URL, end - HOUR, end),
    );

    expect(status).toBe(400);
    expect(body.error).toMatchObject({
      code: "invalid_request",
      message: `end must not be after ${iso(T0 + SCHEDULE_REQUEST_LIMIT_MS)}`,
    });
    await expect(readScheduleEntries(db, CHANNEL_ID)).resolves.toEqual(before);
  });

  it("answers 503 retryable when coverage is still short after the retry", async () => {
    const server = await startServerWithUnwrittenCoverage();

    const { status, body } = await send(
      server,
      "GET",
      windowUrl(PLAYOUT_URL, T0 + DAY, T0 + DAY + HOUR),
    );

    expect(status).toBe(503);
    expect(body.error).toMatchObject({
      code: "schedule_busy",
      retryable: true,
    });
  });
});
