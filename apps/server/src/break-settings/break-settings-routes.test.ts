import { ADS_PER_HOUR_MS } from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { loadConfigurationRevision } from "../schedules/persistence/assignment-sources.js";
import { send } from "../testing/api-requests.js";
import {
  FIXTURE_TIME,
  minutesAfterFixtureTime,
} from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { expectRefusal } from "../testing/refusal-details.js";
import {
  readOnlyScheduleState,
  readScheduleEntries,
} from "../testing/schedule-fixtures.js";
import { startMidEpisode } from "../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";
import {
  DEFAULT_CHANNEL_BREAK_SETTINGS,
  type ChannelBreakSettings,
} from "./contracts.js";

afterEach(cleanUpTestEnvironment);

const SETTINGS_URL = `/channels/${channelFixture.id}/break-settings`;

/** Differs from the defaults in every field, so a dropped or stale field shows. */
const CHOSEN: ChannelBreakSettings = {
  clockAlignment: "never",
  commercialsAir: "between_shows_only",
  adsInShows: "heavy",
  adsInMovies: "normal",
  movieBreaks: "before_and_after_only",
  longestBreakMinutes: 7,
  infomercialStartMinute: 23 * 60,
  infomercialEndMinute: 6 * 60 + 30,
  hideInfomercialTitles: true,
};

function readRows(db: Kysely<DatabaseSchema>) {
  return db.selectFrom("channel_break_settings").selectAll().execute();
}

/** Reads everything a settings write may move. */
async function readProgramming(db: Kysely<DatabaseSchema>) {
  return {
    rows: await readRows(db),
    state: await readOnlyScheduleState(db),
    configurationRevision: await loadConfigurationRevision(
      db,
      channelFixture.id,
    ),
    entries: await readScheduleEntries(db, channelFixture.id),
  };
}

describe("break settings routes", () => {
  it("reads the defaults and kraziBrain's amounts without storing a row", async () => {
    const { server, db } = await startMidEpisode();

    await expect(send(server, "GET", SETTINGS_URL)).resolves.toEqual({
      status: 200,
      body: {
        settings: {
          clockAlignment: "every_couple_of_hours",
          commercialsAir: "during_and_between_shows",
          adsInShows: "light",
          adsInMovies: "light",
          movieBreaks: "throughout",
          longestBreakMinutes: 3,
          infomercialStartMinute: 120,
          infomercialEndMinute: 300,
          hideInfomercialTitles: false,
        },
        adsPerHourMs: ADS_PER_HOUR_MS,
      },
    });
    await expect(readRows(db)).resolves.toEqual([]);
  });

  it.each<Partial<ChannelBreakSettings>>([
    { clockAlignment: "every_couple_of_hours" },
    { clockAlignment: "every_show" },
    { clockAlignment: "never" },
    { commercialsAir: "during_and_between_shows" },
    { commercialsAir: "between_shows_only" },
    { adsInShows: "light" },
    { adsInShows: "normal" },
    { adsInShows: "heavy" },
    { adsInMovies: "light" },
    { adsInMovies: "normal" },
    { adsInMovies: "heavy" },
    { movieBreaks: "throughout" },
    { movieBreaks: "before_and_after_only" },
    { longestBreakMinutes: 1 },
    { longestBreakMinutes: 10 },
    { infomercialStartMinute: 0 },
    { infomercialStartMinute: 1439 },
    { infomercialEndMinute: 0 },
    { infomercialEndMinute: 1439 },
    { hideInfomercialTitles: true },
    { hideInfomercialTitles: false },
  ])("saves %o and leaves the other settings alone", async (change) => {
    const { server } = await startMidEpisode();
    // From a base each choice differs from, so every one is really written.
    const [field] = Object.keys(change) as (keyof ChannelBreakSettings)[];
    const base =
      change[field] === CHOSEN[field] ? DEFAULT_CHANNEL_BREAK_SETTINGS : CHOSEN;
    await send(server, "PATCH", SETTINGS_URL, base);
    const saved = {
      status: 200,
      body: { settings: { ...base, ...change }, adsPerHourMs: ADS_PER_HOUR_MS },
    };

    await expect(send(server, "PATCH", SETTINGS_URL, change)).resolves.toEqual(
      saved,
    );
    await expect(send(server, "GET", SETTINGS_URL)).resolves.toEqual(saved);
  });

  it("keeps Ads in shows while the clock sets the amount", async () => {
    const { server } = await startMidEpisode();
    await send(server, "PATCH", SETTINGS_URL, CHOSEN);

    await send(server, "PATCH", SETTINGS_URL, { clockAlignment: "every_show" });

    await expect(
      send(server, "PATCH", SETTINGS_URL, { clockAlignment: "never" }),
    ).resolves.toMatchObject({ body: { settings: CHOSEN } });
  });

  it.each([
    [
      "an unknown clock choice",
      { clockAlignment: "sometimes" },
      "clockAlignment",
    ],
    ["an unknown place for ads", { commercialsAir: "never" }, "commercialsAir"],
    ["an unknown amount in shows", { adsInShows: "none" }, "adsInShows"],
    ["an unknown amount in movies", { adsInMovies: null }, "adsInMovies"],
    ["an unknown movie choice", { movieBreaks: "never" }, "movieBreaks"],
    [
      "a break under a minute",
      { longestBreakMinutes: 0 },
      "longestBreakMinutes",
    ],
    ["a break over ten", { longestBreakMinutes: 11 }, "longestBreakMinutes"],
    ["part of a minute", { longestBreakMinutes: 2.5 }, "longestBreakMinutes"],
    [
      "a choice to hide titles that is no yes or no",
      { hideInfomercialTitles: 1 },
      "hideInfomercialTitles",
    ],
  ])("refuses %s and writes nothing", async (_, change, path) => {
    const { server, db } = await startMidEpisode();
    await send(server, "PATCH", SETTINGS_URL, CHOSEN);
    const before = await readProgramming(db);

    // Beside a good choice, which must not be saved on its own.
    await expect(
      send(server, "PATCH", SETTINGS_URL, {
        ...DEFAULT_CHANNEL_BREAK_SETTINGS,
        ...change,
      }),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request", fields: [{ path }] } },
    });

    await expect(readProgramming(db)).resolves.toEqual(before);
  });

  it.each([
    ["From", "infomercialStartMinute"],
    ["To", "infomercialEndMinute"],
  ])("refuses a %s outside the day's minutes", async (_, field) => {
    const { server, db } = await startMidEpisode();
    await send(server, "PATCH", SETTINGS_URL, CHOSEN);
    const before = await readProgramming(db);

    for (const minute of [-1, 24 * 60, 90.5]) {
      // Beside a good choice, which must not be saved on its own.
      await expect(
        send(server, "PATCH", SETTINGS_URL, {
          [field]: minute,
          adsInMovies: "light",
        }),
      ).resolves.toMatchObject({
        status: 400,
        body: { error: { code: "invalid_request", fields: [{ path: field }] } },
      });
    }

    await expect(readProgramming(db)).resolves.toEqual(before);
  });

  it("refuses From and To at the same minute, whichever the change names", async () => {
    const { server, db } = await startMidEpisode();
    const before = await readProgramming(db);
    const start = "infomercialStartMinute";
    const end = "infomercialEndMinute";

    // On a channel with no saved row, so the defaults are the other end.
    for (const [change, paths] of [
      [{ [start]: 300 }, [start]],
      [{ [end]: 120 }, [end]],
      [{ [start]: 700, [end]: 700 }, [start, end]],
    ] as const) {
      await expect(
        send(server, "PATCH", SETTINGS_URL, change),
      ).resolves.toMatchObject({
        status: 400,
        body: {
          error: {
            code: "invalid_request",
            fields: paths.map((path) => ({ path })),
          },
        },
      });
    }
    await expect(readProgramming(db)).resolves.toEqual(before);

    // To the old To, which moves in the same change.
    await expect(
      send(server, "PATCH", SETTINGS_URL, { [start]: 300, [end]: 120 }),
    ).resolves.toMatchObject({ status: 200 });
  });

  it.each([
    {},
    { station: "ABC" },
    // Beside a good choice, which must not be saved on its own.
    { station: "ABC", adsInMovies: "heavy" },
  ])("refuses the body %o and writes nothing", async (body) => {
    const { server, db } = await startMidEpisode();
    const before = await readProgramming(db);

    await expect(
      send(server, "PATCH", SETTINGS_URL, body),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request" } },
    });
    await expect(readProgramming(db)).resolves.toEqual(before);
  });

  it.each(["GET", "PATCH"] as const)(
    "refuses an unknown channel on %s",
    async (method) => {
      const { server } = await startMidEpisode();

      const { status, body } = await send(
        server,
        method,
        "/channels/missing/break-settings",
        method === "PATCH" ? CHOSEN : undefined,
      );

      expect(status).toBe(404);
      expectRefusal(body, "channel_not_found", { channelId: "missing" });
    },
  );

  it("deletes the settings with their channel", async () => {
    const { server, db } = await startMidEpisode();
    await send(server, "PATCH", SETTINGS_URL, CHOSEN);
    await expect(readRows(db)).resolves.toHaveLength(1);

    await expect(
      send(server, "DELETE", `/channels/${channelFixture.id}`),
    ).resolves.toMatchObject({ status: 204 });

    await expect(readRows(db)).resolves.toEqual([]);
  });
});

describe("break settings and the schedule", () => {
  it.each<Partial<ChannelBreakSettings>>([
    { adsInMovies: "heavy" },
    { infomercialStartMinute: 60 },
    { infomercialEndMinute: 360 },
    { infomercialStartMinute: 60, hideInfomercialTitles: true },
  ])(
    "regenerates for %o from the boundary and never touches the airing entry",
    async (change) => {
      const { server, db } = await startMidEpisode();
      const before = await readProgramming(db);

      await send(server, "PATCH", SETTINGS_URL, change);

      const after = await readProgramming(db);
      expect(before.entries[0]).toMatchObject({ starts_at: FIXTURE_TIME });
      expect(after.entries[0]).toEqual(before.entries[0]);
      expect(after.entries[1].sequence_number).toBeGreaterThan(
        before.entries.at(-1)!.sequence_number,
      );
      expect(after.state.schedule_revision).toBe(
        before.state.schedule_revision + 1,
      );
      expect(after.configurationRevision).toBe(
        before.configurationRevision + 1,
      );
    },
  );

  it("saves hiding titles alone without touching the schedule", async () => {
    const { server, db } = await startMidEpisode();
    const before = await readProgramming(db);

    for (const hideInfomercialTitles of [true, false]) {
      await expect(
        send(server, "PATCH", SETTINGS_URL, { hideInfomercialTitles }),
      ).resolves.toMatchObject({
        status: 200,
        body: { settings: { hideInfomercialTitles } },
      });
      await expect(readProgramming(db)).resolves.toEqual({
        ...before,
        rows: [
          expect.objectContaining({
            hide_infomercial_titles: hideInfomercialTitles ? 1 : 0,
          }),
        ],
      });
    }
  });

  it("changes nothing when a write names what already holds, saved or default", async () => {
    const { server, db, clock } = await startMidEpisode();
    const unsaved = await readProgramming(db);

    await expect(
      send(server, "PATCH", SETTINGS_URL, DEFAULT_CHANNEL_BREAK_SETTINGS),
    ).resolves.toMatchObject({
      status: 200,
      body: { settings: DEFAULT_CHANNEL_BREAK_SETTINGS },
    });
    await expect(readProgramming(db)).resolves.toEqual(unsaved);

    await send(server, "PATCH", SETTINGS_URL, CHOSEN);
    const saved = await readProgramming(db);
    // Later, so a write would move the updated times.
    clock.advance(1_000);
    for (const same of [CHOSEN, { adsInShows: CHOSEN.adsInShows }]) {
      await expect(
        send(server, "PATCH", SETTINGS_URL, same),
      ).resolves.toMatchObject({ status: 200, body: { settings: CHOSEN } });
      await expect(readProgramming(db)).resolves.toEqual(saved);
    }
  });

  it("keeps when the settings were first saved", async () => {
    const { server, db, clock } = await startMidEpisode();
    await send(server, "PATCH", SETTINGS_URL, CHOSEN);
    clock.advance(1_000);

    await send(server, "PATCH", SETTINGS_URL, { longestBreakMinutes: 4 });

    const savedAt = minutesAfterFixtureTime(10);
    await expect(readRows(db)).resolves.toMatchObject([
      { created_at: savedAt, updated_at: savedAt + 1_000 },
    ]);
  });
});
