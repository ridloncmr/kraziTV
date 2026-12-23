import { afterEach, describe, expect, it } from "vitest";

import { send } from "../testing/api-requests.js";
import { savedProfileFixture } from "../testing/broadcast-profile-fixtures.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { manualClock } from "../testing/manual-clock.js";
import { RecordingChannelRuntime } from "../testing/recording-channel-runtime.js";
import { startScheduleScenarioServer } from "../testing/schedule-server.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../testing/test-environment.js";
import { BroadcastProfileRepository } from "./broadcast-profile-repository.js";

afterEach(cleanUpTestEnvironment);

const PROFILE_URL = `/channels/${channelFixture.id}/broadcast-profile`;
const RESTART_URL = `/channels/${channelFixture.id}/broadcast-restart`;
const DEFAULTS = {
  sizeMode: "auto",
  ceiling: 1080,
  quality: "normal",
  effort: "medium",
  deinterlace: "when_needed",
  narrowAspect: "native",
  sound: "stereo",
};
/** Boots a server holding the fixture channel, with profiles saved on a manual clock. */
async function startProfileServer() {
  const clock = manualClock(FIXTURE_TIME);
  const { server, db } = await startTestServer({
    seed: async (db) => {
      await db.insertInto("channels").values(channelFixture).execute();
    },
    overrides: (db) => ({
      broadcastProfiles: new BroadcastProfileRepository(db, {
        now: clock.now,
      }),
    }),
  });
  return { server, db, clock };
}

describe("broadcast profile routes", () => {
  it("reads the defaults without storing a row", async () => {
    const { server, db } = await startProfileServer();

    await expect(send(server, "GET", PROFILE_URL)).resolves.toEqual({
      status: 200,
      body: DEFAULTS,
    });
    await expect(
      db.selectFrom("channel_broadcast_profiles").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it("saves a profile, then replaces it", async () => {
    const { server, db, clock } = await startProfileServer();

    for (const profile of [
      savedProfileFixture,
      { ...DEFAULTS, ceiling: 720 },
    ]) {
      await expect(send(server, "PUT", PROFILE_URL, profile)).resolves.toEqual({
        status: 200,
        body: profile,
      });
      await expect(send(server, "GET", PROFILE_URL)).resolves.toEqual({
        status: 200,
        body: profile,
      });
      clock.advance(1_000);
    }

    await expect(
      db
        .selectFrom("channel_broadcast_profiles")
        .select(["created_at", "updated_at"])
        .execute(),
    ).resolves.toEqual([
      { created_at: FIXTURE_TIME, updated_at: FIXTURE_TIME + 1_000 },
    ]);
  });

  it.each([
    ["sizeMode", "native"],
    ["ceiling", 576],
    ["ceiling", "1080"],
    ["quality", "best"],
    ["effort", "slow"],
    ["deinterlace", "auto"],
    ["narrowAspect", "stretch"],
    ["narrowAspect", undefined],
    ["sound", "5.1"],
    ["sound", undefined],
  ])("refuses %s %s and keeps the saved profile", async (field, value) => {
    const { server } = await startProfileServer();
    await send(server, "PUT", PROFILE_URL, savedProfileFixture);

    await expect(
      send(server, "PUT", PROFILE_URL, { ...DEFAULTS, [field]: value }),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request", fields: [{ path: field }] } },
    });
    await expect(send(server, "GET", PROFILE_URL)).resolves.toMatchObject({
      body: savedProfileFixture,
    });
  });

  it.each([1440, 2160])(
    "saves the ceiling %i without a hardware encoder",
    async (ceiling) => {
      const { server } = await startProfileServer();
      const profile = { ...DEFAULTS, ceiling };

      await expect(send(server, "PUT", PROFILE_URL, profile)).resolves.toEqual({
        status: 200,
        body: profile,
      });
      await expect(send(server, "GET", PROFILE_URL)).resolves.toEqual({
        status: 200,
        body: profile,
      });
    },
  );

  it("refuses an unknown field", async () => {
    const { server } = await startProfileServer();

    await expect(
      send(server, "PUT", PROFILE_URL, { ...DEFAULTS, bitrate: 8_000 }),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request" } },
    });
  });

  it.each(["GET", "PUT"] as const)(
    "reports an unknown channel on %s",
    async (method) => {
      const { server } = await startProfileServer();

      await expect(
        send(
          server,
          method,
          "/channels/missing/broadcast-profile",
          method === "PUT" ? DEFAULTS : undefined,
        ),
      ).resolves.toMatchObject({
        status: 404,
        body: { error: { code: "channel_not_found" } },
      });
    },
  );

  it("deletes the profile with its channel", async () => {
    const { server, db } = await startProfileServer();
    await send(server, "PUT", PROFILE_URL, savedProfileFixture);

    await expect(
      send(server, "DELETE", `/channels/${channelFixture.id}`),
    ).resolves.toMatchObject({ status: 204 });

    await expect(
      db.selectFrom("channel_broadcast_profiles").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it("leaves the schedule and every revision unchanged on a save", async () => {
    const { server, db, clock } = await startScheduleScenarioServer();
    const readProgramming = async () => ({
      states: await db
        .selectFrom("channel_schedule_states")
        .selectAll()
        .execute(),
      settings: await db
        .selectFrom("channel_programming_settings")
        .selectAll()
        .execute(),
      entries: await db.selectFrom("schedule_entries").selectAll().execute(),
      blocks: await db.selectFrom("programming_blocks").selectAll().execute(),
    });
    // A saved setting gives the channel a stored configuration revision.
    await send(
      server,
      "PUT",
      `/channels/${channelFixture.id}/programming-settings`,
      {
        marathonChancePercent: 10,
        marathonMinOrdinaryRounds: 2,
      },
    );
    const before = await readProgramming();
    expect(before.entries).not.toEqual([]);
    expect(before.settings).toHaveLength(1);
    // Later, so a regeneration would move updated times.
    clock.advance(60_000);

    await expect(
      send(server, "PUT", PROFILE_URL, savedProfileFixture),
    ).resolves.toMatchObject({ status: 200 });

    await expect(readProgramming()).resolves.toEqual(before);
  });
});

describe("POST /channels/:id/broadcast-restart", () => {
  /** Boots a server holding the fixture channel over a recording runtime. */
  async function startRestartServer(
    options: { enabled?: boolean; channelStopTimeoutMs?: number } = {},
  ) {
    const { enabled = true, channelStopTimeoutMs } = options;
    const runtime = new RecordingChannelRuntime();
    const { server, dependencies } = await startTestServer({
      channelStopTimeoutMs,
      seed: async (db) => {
        await db
          .insertInto("channels")
          .values({ ...channelFixture, enabled: enabled ? 1 : 0 })
          .execute();
      },
      overrides: () => ({ channelRuntime: runtime }),
    });
    return { server, runtime, channels: dependencies.channels };
  }

  const cleanupFailed = {
    status: 503,
    body: {
      error: {
        code: "channel_runtime_cleanup_failed",
        // The channel is named in details only.
        message: expect.not.stringContaining(channelFixture.id),
        channelId: channelFixture.id,
        operation: "restart",
        retryable: true,
      },
    },
  };

  it("interrupts the channel's broadcast and leaves it enabled", async () => {
    const { server, runtime, channels } = await startRestartServer();

    await expect(send(server, "POST", RESTART_URL)).resolves.toMatchObject({
      status: 204,
    });

    expect(runtime.stops).toEqual([
      { channelId: channelFixture.id, reason: "interrupted" },
    ]);
    await expect(channels.findById(channelFixture.id)).resolves.toMatchObject({
      enabled: true,
    });
  });

  it("reports a failed stop as retryable, then succeeds on retry", async () => {
    const { server, runtime } = await startRestartServer();
    runtime.failure = new Error("ffmpeg would not exit");

    await expect(send(server, "POST", RESTART_URL)).resolves.toEqual(
      cleanupFailed,
    );

    runtime.failure = undefined;
    await expect(send(server, "POST", RESTART_URL)).resolves.toMatchObject({
      status: 204,
    });
  });

  it("reports a stop that never settles at the deadline", async () => {
    const { server, runtime } = await startRestartServer({
      channelStopTimeoutMs: 50,
    });
    runtime.onStop = () => new Promise<void>(() => {});

    await expect(send(server, "POST", RESTART_URL)).resolves.toEqual(
      cleanupFailed,
    );
  });

  it("refuses a disabled channel without stopping anything", async () => {
    const { server, runtime } = await startRestartServer({ enabled: false });

    await expect(send(server, "POST", RESTART_URL)).resolves.toMatchObject({
      status: 409,
      body: { error: { code: "channel_disabled" } },
    });
    expect(runtime.stops).toEqual([]);
  });

  it("refuses an unknown channel without stopping anything", async () => {
    const { server, runtime } = await startRestartServer();

    await expect(
      send(server, "POST", "/channels/missing/broadcast-restart"),
    ).resolves.toMatchObject({
      status: 404,
      body: { error: { code: "channel_not_found" } },
    });
    expect(runtime.stops).toEqual([]);
  });
});
