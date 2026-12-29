import { setTimeout as delay } from "node:timers/promises";

import {
  DEFAULT_BROADCAST_PROFILE,
  SystemRuntime,
  type ChannelStreamManagerContract,
  type TimerScheduler,
} from "@krazitv/signal";
import type { Kysely } from "kysely";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectRefusal } from "../testing/refusal-details.js";

import { iso, send } from "../testing/api-requests.js";
import { captureLogLines } from "../testing/captured-log-lines.js";
import { savedProfileFixture } from "../testing/broadcast-profile-fixtures.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { writeFailingHardwareFfmpeg } from "../testing/failing-hardware-ffmpeg.js";
import { holdWriteAuthority } from "../testing/hold-write-authority.js";
import { manualClock } from "../testing/manual-clock.js";
import { ManualTimers } from "../testing/manual-timers.js";
import { sequentialIds } from "../testing/record-sources.js";
import { RecordingSignalPackager } from "../testing/recording-signal-packager.js";
import { saveReservation } from "../testing/reservation-fixtures.js";
import {
  seedScheduleScenario,
  type ScheduleScenarioOptions,
} from "../testing/schedule-fixtures.js";
import {
  JOINABLE_OUTPUT,
  ScriptedSignalPackager,
  transportPacket,
} from "../testing/scripted-signal-packager.js";
import { settleWithin } from "../testing/settle-within.js";
import {
  listenOnLoopback,
  openStreamRequest,
  readChunk,
  responseFinished,
} from "../testing/stream-client.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  openTestDatabase,
  startTestServer,
} from "../testing/test-environment.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { composeVideoEncoding } from "../video-encoder/video-encoding-composition.js";
import { PlayoutService } from "../playout/playout-service.js";
import { ScheduleService } from "../schedules/schedule-service.js";
import { composeChannelStreamManager } from "./runtime/channel-stream-composition.js";

const MINUTE = 60_000;
// Eight minutes into the second of three chronological episodes.
const MID_SECOND = FIXTURE_TIME + 30 * MINUTE;
const SECOND_ENDS_AT = FIXTURE_TIME + 45 * MINUTE;
const CHANNEL_ID = channelFixture.id;
const CHANNEL_URL = `/channels/${CHANNEL_ID}`;
const STREAM_URL = `${CHANNEL_URL}/stream`;
const EPISODES: ScheduleScenarioOptions = {
  items: [22, 23, 24].map((minutes) => ({ durationMs: minutes * MINUTE })),
  source: "chronological",
};

const managers: ChannelStreamManagerContract[] = [];

// Managers settle before the database closes, because a worker reads playout.
afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.shutdown()));
  await cleanUpTestEnvironment();
});

// Composes the real manager over the scenario, by default with a scripted
// packager in place of FFmpeg, serving both tunes and administrative stops. The
// schedule anchors at FIXTURE_TIME on startup; the clock then moves eight
// minutes into the second episode.
async function startStreamingServer(
  scenario: Partial<ScheduleScenarioOptions> = {},
  {
    composeEncoding,
    timers = new SystemRuntime(),
    dataDirectory,
    ...options
  }: {
    startupTimeoutMs?: number;
    /** Runs the workers' sleeps and deadlines; real timers unless given. */
    timers?: TimerScheduler;
    /** Where the database lives, for a test that opens it a second time. */
    dataDirectory?: string;
    /** Encodes with the real packager and its encoder setting instead. */
    composeEncoding?: (
      db: Kysely<DatabaseSchema>,
    ) => ReturnType<typeof composeVideoEncoding>;
  } = {},
) {
  const clock = manualClock(FIXTURE_TIME);
  const packager = new ScriptedSignalPackager();
  let recording = new RecordingSignalPackager(packager);
  const { server, db } = await startTestServer({
    dataDirectory,
    seed: async (db) => {
      await seedScheduleScenario(db, { ...EPISODES, ...scenario });
    },
    overrides: (db, defaults) => {
      const schedules = new ScheduleService(db, {
        now: clock.now,
        createId: sequentialIds("entry"),
      });
      const playout = new PlayoutService(db, schedules);
      const encoding = composeEncoding?.(db);
      if (encoding !== undefined) {
        recording = new RecordingSignalPackager(encoding.packager);
      }
      const manager = composeChannelStreamManager({
        db,
        playout,
        channels: defaults.channels,
        log: pino({ level: "silent" }),
        programmingTimezone: "UTC",
        packager: recording,
        runtime: {
          now: clock.now,
          setTimeout: (callback, delayMs) =>
            timers.setTimeout(callback, delayMs),
        },
        ...options,
      });
      managers.push(manager);
      // One manager serves tunes and administrative stops, as in index.ts.
      return {
        schedules,
        playout,
        channelStreams: manager,
        channelRuntime: manager,
        ...(encoding && { videoEncoder: encoding.videoEncoder }),
      };
    },
  });
  await server.ready();
  clock.set(MID_SECOND);
  return { server, db, packager, recording, clock };
}

describe("channel stream acceptance", () => {
  it("joins two viewers to one worker at the current item's offset", async () => {
    const { server, packager } = await startStreamingServer();
    const baseUrl = await listenOnLoopback(server);

    const first = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    const second = await openStreamRequest(`${baseUrl}${STREAM_URL}`);

    expect(first.response.statusCode).toBe(200);
    expect(first.response.headers["content-type"]).toBe("video/MP2T");
    expect(second.response.statusCode).toBe(200);
    expect(packager.sessions).toHaveLength(1);
    expect(packager.sessions[0]?.item).toMatchObject({
      channelId: CHANNEL_ID,
      mediaItemId: "item-002",
      mediaOffsetMs: 8 * MINUTE,
    });
    expect(await readChunk(first.response)).toEqual(JOINABLE_OUTPUT);
    expect(await readChunk(second.response)).toEqual(JOINABLE_OUTPUT);
  });

  it("keeps the other viewer live when one disconnects", async () => {
    const { server, packager } = await startStreamingServer();
    const baseUrl = await listenOnLoopback(server);
    const leaving = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    const staying = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    await readChunk(leaving.response);
    await readChunk(staying.response);

    leaving.request.destroy();
    await vi.waitFor(() => expect(leaving.response.closed).toBe(true));
    const later = transportPacket(256);
    packager.sessions[0]?.output.write(later);

    expect(await readChunk(staying.response)).toEqual(later);
    expect(packager.sessions[0]?.stopped).toBe(false);
  });

  it("answers 404 for an unknown channel without starting a worker", async () => {
    const { server, packager } = await startStreamingServer();

    const { status, body } = await send(server, "GET", "/channels/nope/stream");

    expect(status).toBe(404);
    expect(body).toMatchObject({ error: { code: "channel_not_found" } });
    expect(packager.sessions).toHaveLength(0);
  });

  it("answers 409 for a disabled channel without starting a worker", async () => {
    const { server, packager } = await startStreamingServer({ enabled: false });

    const { status, body } = await send(server, "GET", STREAM_URL);

    expect(status).toBe(409);
    expectRefusal(body, "channel_disabled", { channelId: CHANNEL_ID });
    expect(packager.sessions).toHaveLength(0);
  });

  it("answers 409 when nothing airs on the channel", async () => {
    const { server, packager } = await startStreamingServer({ source: null });

    const { status, body } = await send(server, "GET", STREAM_URL);

    expect(status).toBe(409);
    expect(body).toMatchObject({ error: { code: "no_current_playout" } });
    expect(packager.sessions).toHaveLength(0);
  });

  it("answers a retryable 503 and stops the session when readiness times out", async () => {
    const { server, packager } = await startStreamingServer(
      {},
      { startupTimeoutMs: 50 },
    );
    packager.readiness = "never";

    const { status, body } = await send(server, "GET", STREAM_URL);

    expect(status).toBe(503);
    expect(body).toMatchObject({
      error: { code: "stream_startup_timeout", retryable: true },
    });
    await vi.waitFor(() => expect(packager.sessions[0]?.stopped).toBe(true));
  });

  it("ends live streams and stops the session when the server closes", async () => {
    const { server, packager } = await startStreamingServer();
    const baseUrl = await listenOnLoopback(server);
    const viewer = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    await readChunk(viewer.response);

    await settleWithin(server.close(), 2_000, "server close");

    await responseFinished(viewer.response);
    expect(packager.sessions[0]?.stopped).toBe(true);
  });
});

describe("administrative stops", () => {
  // Tunes one viewer and reads its first chunk, so a worker is live.
  async function startWatchedChannel() {
    const { server, packager } = await startStreamingServer();
    const baseUrl = await listenOnLoopback(server);
    const viewer = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    await readChunk(viewer.response);
    return { server, packager, baseUrl, viewer };
  }

  it("closes viewers and stops the session before a disable answers", async () => {
    const { server, packager, viewer } = await startWatchedChannel();

    const { status } = await send(server, "PATCH", CHANNEL_URL, {
      enabled: false,
    });

    expect(status).toBe(200);
    expect(packager.sessions[0]?.stopped).toBe(true);
    await settleWithin(responseFinished(viewer.response), 1_000, "viewer end");
    const tune = await send(server, "GET", STREAM_URL);
    expect(tune.status).toBe(409);
    expect(packager.sessions).toHaveLength(1);
  });

  it("closes viewers and stops the session before a delete answers", async () => {
    const { server, packager, viewer } = await startWatchedChannel();

    const { status } = await send(server, "DELETE", CHANNEL_URL);

    expect(status).toBe(204);
    expect(packager.sessions[0]?.stopped).toBe(true);
    await settleWithin(responseFinished(viewer.response), 1_000, "viewer end");
    expect((await send(server, "GET", STREAM_URL)).status).toBe(404);
  });

  it("keeps a failed disable committed and finishes cleanup on retry", async () => {
    const { server, packager } = await startWatchedChannel();
    packager.stopFailure = new Error("session stop failed");

    const failed = await send(server, "PATCH", CHANNEL_URL, { enabled: false });

    expect(failed.status).toBe(503);
    expect(failed.body).toMatchObject({
      error: {
        code: "channel_runtime_cleanup_failed",
        retryable: true,
        persistenceCommitted: true,
      },
    });
    expect((await send(server, "GET", CHANNEL_URL)).body.enabled).toBe(false);
    expect(packager.sessions[0]?.stopped).toBe(false);

    packager.stopFailure = undefined;
    const retried = await send(server, "PATCH", CHANNEL_URL, {
      enabled: false,
    });

    expect(retried.status).toBe(200);
    expect(packager.sessions[0]?.stopped).toBe(true);
  });

  it("keeps a failed delete committed and finishes cleanup on retry", async () => {
    const { server, packager } = await startWatchedChannel();
    packager.stopFailure = new Error("session stop failed");

    const failed = await send(server, "DELETE", CHANNEL_URL);

    expect(failed.status).toBe(503);
    expect(failed.body).toMatchObject({
      error: { code: "channel_runtime_cleanup_failed", retryable: true },
    });
    expect((await send(server, "GET", CHANNEL_URL)).status).toBe(404);

    packager.stopFailure = undefined;
    const retried = await send(server, "DELETE", CHANNEL_URL);

    expect(retried.status).toBe(204);
    expect(packager.sessions[0]?.stopped).toBe(true);
  });

  it("blocks re-enable until cleanup settles, then tunes a new worker", async () => {
    const { server, packager, baseUrl } = await startWatchedChannel();
    packager.stopFailure = new Error("session stop failed");
    await send(server, "PATCH", CHANNEL_URL, { enabled: false });

    const blocked = await send(server, "PATCH", CHANNEL_URL, { enabled: true });

    expect(blocked.status).toBe(503);
    expect(blocked.body).toMatchObject({
      error: {
        code: "channel_runtime_cleanup_failed",
        persistenceCommitted: false,
      },
    });
    expect((await send(server, "GET", CHANNEL_URL)).body.enabled).toBe(false);

    packager.stopFailure = undefined;
    const enabled = await send(server, "PATCH", CHANNEL_URL, { enabled: true });
    const viewer = await openStreamRequest(`${baseUrl}${STREAM_URL}`);

    expect(enabled.status).toBe(200);
    expect(packager.sessions[0]?.stopped).toBe(true);
    expect(viewer.response.statusCode).toBe(200);
    expect(await readChunk(viewer.response)).toEqual(JOINABLE_OUTPUT);
    expect(packager.sessions).toHaveLength(2);
    expect(packager.sessions[1]?.stopped).toBe(false);
  });

  it("keeps the stream live across a rename", async () => {
    const { server, packager, viewer } = await startWatchedChannel();

    const { status } = await send(server, "PATCH", CHANNEL_URL, {
      name: "Renamed",
    });
    const later = transportPacket(256);
    packager.sessions[0]?.output.write(later);

    expect(status).toBe(200);
    expect(await readChunk(viewer.response)).toEqual(later);
    expect(packager.sessions[0]?.stopped).toBe(false);
  });
});

describe("broadcast profile", () => {
  const PROFILE_URL = `${CHANNEL_URL}/broadcast-profile`;
  const RESTART_URL = `${CHANNEL_URL}/broadcast-restart`;

  it("starts a session with the saved profile", async () => {
    const { server, recording } = await startStreamingServer();
    await send(server, "PUT", PROFILE_URL, savedProfileFixture);
    const baseUrl = await listenOnLoopback(server);

    await openStreamRequest(`${baseUrl}${STREAM_URL}`);

    expect(recording.sessions.map((each) => each.broadcastProfile)).toEqual([
      savedProfileFixture,
    ]);
  });

  it("keeps a running session on its profile across a save, until a restart", async () => {
    const { server, recording, clock } = await startStreamingServer();
    const baseUrl = await listenOnLoopback(server);
    const viewer = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    await readChunk(viewer.response);

    await send(server, "PUT", PROFILE_URL, savedProfileFixture);
    // A special started now makes the worker look up what airs and commit it
    // after the save.
    clock.set(MID_SECOND + MINUTE);
    const special = await saveReservation(
      server,
      "POST",
      `${CHANNEL_URL}/reservations`,
      {
        startsAt: "now",
        interrupts: true,
        source: { kind: "media_items", mediaItemIds: ["item-001"] },
      },
    );
    expect(special.status).toBe(201);
    await vi.waitFor(() =>
      expect(recording.sessions[0]?.commits).toHaveLength(1),
    );
    expect(recording.sessions.map((each) => each.broadcastProfile)).toEqual([
      DEFAULT_BROADCAST_PROFILE,
    ]);
    expect(viewer.response.closed).toBe(false);

    const restarted = await send(server, "POST", RESTART_URL);

    expect(restarted.status).toBe(204);
    expect(recording.sessions[0]?.stopped).toBe(true);
    await settleWithin(responseFinished(viewer.response), 1_000, "viewer end");
    const next = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    expect(next.response.statusCode).toBe(200);
    expect(recording.sessions.map((each) => each.broadcastProfile)).toEqual([
      DEFAULT_BROADCAST_PROFILE,
      savedProfileFixture,
    ]);
  });

  it("restarts a channel nobody is watching without starting a session", async () => {
    const { server, packager } = await startStreamingServer();

    const restarted = await send(server, "POST", RESTART_URL);

    expect(restarted.status).toBe(204);
    expect(packager.sessions).toHaveLength(0);
  });
});

describe("source hints", () => {
  it("leaves the airing file alone when its hints are saved, using them the next time it starts", async () => {
    const { server, recording, clock } = await startStreamingServer();
    const baseUrl = await listenOnLoopback(server);
    const viewer = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    await readChunk(viewer.response);
    const hints = { interlaced: true, shape: "4:3", playSafe: false };

    const saved = await send(
      server,
      "PUT",
      "/media-items/item-002/source-hints",
      hints,
    );
    expect(saved.status).toBe(200);
    // A special of the same file starts it again on the same signal. A save
    // that restarted the airing file would show as a commit before this one.
    clock.set(MID_SECOND + MINUTE);
    const special = await saveReservation(
      server,
      "POST",
      `${CHANNEL_URL}/reservations`,
      {
        startsAt: "now",
        interrupts: true,
        source: { kind: "media_items", mediaItemIds: ["item-002"] },
      },
    );
    expect(special.status).toBe(201);
    await vi.waitFor(() =>
      expect(recording.sessions[0]?.commits.length).toBeGreaterThan(0),
    );

    expect(recording.sessions).toHaveLength(1);
    const [session] = recording.sessions;
    expect(session?.initialItem).toMatchObject({
      mediaItemId: "item-002",
      sourceHints: null,
    });
    expect(session?.commits.map(({ item }) => item)).toEqual([
      expect.objectContaining({
        mediaItemId: "item-002",
        mediaOffsetMs: 0,
        sourceHints: hints,
      }),
    ]);
    expect(viewer.response.closed).toBe(false);
  });
});

describe("broadcast on the now route", () => {
  const NOW_URL = `${CHANNEL_URL}/now`;

  it("answers what the worker sends from its first viewer until it stops", async () => {
    const { server } = await startStreamingServer();
    expect((await send(server, "GET", NOW_URL)).body.broadcast).toBeNull();
    const baseUrl = await listenOnLoopback(server);
    const viewer = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    await readChunk(viewer.response);

    const { body } = await send(server, "GET", NOW_URL);

    expect(body.broadcast.item).toMatchObject({
      type: "program",
      scheduleEntryId: body.currentItem.scheduleEntryId,
      startsAt: body.currentItem.startsAt,
    });

    await send(server, "POST", `${CHANNEL_URL}/broadcast-restart`);
    expect((await send(server, "GET", NOW_URL)).body.broadcast).toBeNull();
  });

  // The executable that plays FFmpeg is a shell script.
  it.runIf(process.platform !== "win32")(
    "gives the plan last logged, after a chip failed the item, and no media path",
    async () => {
      const ffmpegPath = await writeFailingHardwareFfmpeg(
        await createTemporaryDirectory(),
      );
      const { lines, stream } = captureLogLines();
      const { server, clock } = await startStreamingServer(
        {},
        {
          composeEncoding: (db) =>
            composeVideoEncoding({
              db,
              log: pino({ base: null, timestamp: false }, stream),
              runtime: new SystemRuntime(),
              ffmpegPath,
              hasCatchUpRate: false,
              offAirFontFile: undefined,
            }),
        },
      );
      // From an item's very start there is no backlog to wait for.
      clock.set(FIXTURE_TIME);
      const baseUrl = await listenOnLoopback(server);
      // Joins the check listening started, so none still runs below.
      const found = await send(server, "POST", "/settings/video-encoder/test");
      const viewer = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
      await readChunk(viewer.response);

      const { body } = await send(server, "GET", NOW_URL);

      const planned = lines.filter(({ msg }) => msg === "signal_item_planned");
      expect(planned).toHaveLength(2);
      const { plan, encoder } = body.broadcast;
      const { level, msg, channelId, scheduleEntryId, mediaItemId, ...logged } =
        planned[1];
      void [level, msg, channelId, mediaItemId];
      expect(plan).toEqual(logged);
      expect(body.broadcast.item.scheduleEntryId).toBe(scheduleEntryId);
      expect(plan.reasons).toContainEqual({
        rule: "encoder",
        name: "libx264",
        because: "retry",
      });
      expect(encoder).toEqual(found.body);
      expect(encoder.active).toMatch(/^h264_/);
      expect(JSON.stringify(body)).not.toContain("/media/");
    },
  );
});

describe("server shutdown", () => {
  it("settles a still-starting worker and answers its tune", async () => {
    const { server, packager } = await startStreamingServer();
    packager.readiness = "never";
    const baseUrl = await listenOnLoopback(server);
    const tune = openStreamRequest(`${baseUrl}${STREAM_URL}`);
    await vi.waitFor(() => expect(packager.sessions).toHaveLength(1));

    await settleWithin(server.close(), 2_000, "server close");

    const { response } = await tune;
    expect(response.statusCode).toBe(503);
    expect(packager.sessions[0]?.stopped).toBe(true);
  });
});

describe("a database busy across a program's end", () => {
  // Takes write authority once the next program is prepared and gives it back
  // `lateMs` after the boundary, which is when the transition can commit. A
  // scan's commit holds the server's one connection, so the transition queues
  // for it. Another process holds only the lock, so the coordinator retries in
  // real time, for `retryingMs` of it.
  async function crossBoundaryLate(
    lateMs: number,
    anotherProcess?: { retryingMs: number },
  ) {
    const timers = new ManualTimers();
    const dataDirectory = await createTemporaryDirectory();
    const { server, db, recording, clock } = await startStreamingServer(
      {},
      { timers, dataDirectory },
    );
    const baseUrl = await listenOnLoopback(server);
    const viewer = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    await readChunk(viewer.response);
    const toBoundaryMs = SECOND_ENDS_AT - MID_SECOND;
    const leadMs = 3_000;
    await vi.waitFor(() =>
      expect(timers.delays).toContain(toBoundaryMs - leadMs),
    );
    clock.set(SECOND_ENDS_AT - leadMs);
    timers.fire(toBoundaryMs - leadMs);
    await vi.waitFor(() => expect(timers.delays).toEqual([leadMs]));

    const holder =
      anotherProcess === undefined
        ? db
        : (await openTestDatabase(dataDirectory)).db;
    const held = await holdWriteAuthority(holder);
    try {
      clock.set(SECOND_ENDS_AT);
      timers.fire(leadMs);
      // The commit's own deadline: only now is the transition waiting.
      await vi.waitFor(() => expect(timers.delays).toEqual([8_000]));
      if (anotherProcess !== undefined) await delay(anotherProcess.retryingMs);
      clock.advance(lateMs);
    } finally {
      await held.release();
    }
    return { recording, viewer };
  }

  it("airs the next program to the same viewer when it is free 7 seconds late", async () => {
    const { recording, viewer } = await crossBoundaryLate(7_000);

    await vi.waitFor(() =>
      expect(recording.sessions[0]?.commits).toHaveLength(1),
    );
    expect(recording.sessions[0]?.commits[0]?.item).toMatchObject({
      mediaItemId: "item-003",
      mediaOffsetMs: 0,
    });
    expect(recording.sessions).toHaveLength(1);
    expect(viewer.response.closed).toBe(false);
  });

  it("keeps retrying past 2 seconds while another process holds the lock", async () => {
    const { recording, viewer } = await crossBoundaryLate(7_000, {
      retryingMs: 3_000,
    });

    await vi.waitFor(() =>
      expect(recording.sessions[0]?.commits).toHaveLength(1),
    );
    expect(viewer.response.closed).toBe(false);
  });

  it("ends the broadcast when it is not free within 8 seconds", async () => {
    const { recording, viewer } = await crossBoundaryLate(8_000);

    await settleWithin(responseFinished(viewer.response), 1_000, "viewer end");
    expect(recording.sessions[0]?.commits).toHaveLength(0);
    expect(recording.sessions[0]?.stopped).toBe(true);
  });
});

describe("interrupting reservations", () => {
  it("cuts into a special started now on the live signal without dropping the viewer", async () => {
    const { server, recording, clock } = await startStreamingServer();
    const baseUrl = await listenOnLoopback(server);
    const viewer = await openStreamRequest(`${baseUrl}${STREAM_URL}`);
    await readChunk(viewer.response);
    clock.set(MID_SECOND + MINUTE);

    const created = await saveReservation(
      server,
      "POST",
      `${CHANNEL_URL}/reservations`,
      {
        startsAt: "now",
        interrupts: true,
        source: { kind: "media_items", mediaItemIds: ["item-001"] },
      },
    );

    expect(created.status).toBe(201);
    expect(created.body.startsAt).toBe(iso(MID_SECOND + MINUTE));
    await vi.waitFor(() =>
      expect(recording.sessions[0]?.commits).toHaveLength(1),
    );
    expect(recording.sessions).toHaveLength(1);
    expect(recording.sessions[0]?.commits[0]?.item).toMatchObject({
      kind: "program",
      mediaItemId: "item-001",
      mediaOffsetMs: 0,
    });
    expect(viewer.response.closed).toBe(false);
  });
});
