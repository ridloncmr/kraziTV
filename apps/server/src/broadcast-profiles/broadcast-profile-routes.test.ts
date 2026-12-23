import { afterEach, describe, expect, it } from "vitest";

import { send } from "../testing/api-requests.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { manualClock } from "../testing/manual-clock.js";
import { startScheduleScenarioServer } from "../testing/schedule-server.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../testing/test-environment.js";
import { BroadcastProfileRepository } from "./broadcast-profile-repository.js";

afterEach(cleanUpTestEnvironment);

const PROFILE_URL = `/channels/${channelFixture.id}/broadcast-profile`;
const DEFAULTS = {
  sizeMode: "auto",
  ceiling: 1080,
  quality: "normal",
  effort: "medium",
  deinterlace: "when_needed",
  narrowAspect: "native",
};
// Differs from the defaults in every field, so a dropped column shows.
const SAVED = {
  sizeMode: "fixed",
  ceiling: 480,
  quality: "better",
  effort: "highest",
  deinterlace: "never",
  narrowAspect: "pillarbox",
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

    for (const profile of [SAVED, { ...DEFAULTS, ceiling: 720 }]) {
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
    ["ceiling", 1440],
    ["ceiling", 2160],
    ["ceiling", "1080"],
    ["quality", "best"],
    ["effort", "slow"],
    ["deinterlace", "auto"],
    ["narrowAspect", "stretch"],
    ["narrowAspect", undefined],
  ])("refuses %s %s and keeps the saved profile", async (field, value) => {
    const { server } = await startProfileServer();
    await send(server, "PUT", PROFILE_URL, SAVED);

    await expect(
      send(server, "PUT", PROFILE_URL, { ...DEFAULTS, [field]: value }),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request", fields: [{ path: field }] } },
    });
    await expect(send(server, "GET", PROFILE_URL)).resolves.toMatchObject({
      body: SAVED,
    });
  });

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
    await send(server, "PUT", PROFILE_URL, SAVED);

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
      send(server, "PUT", PROFILE_URL, SAVED),
    ).resolves.toMatchObject({ status: 200 });

    await expect(readProgramming()).resolves.toEqual(before);
  });
});
