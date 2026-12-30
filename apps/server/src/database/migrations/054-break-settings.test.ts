import type { Insertable, Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { ChannelBreakSettingsTable } from "../schema/channel-break-settings-table.js";
import { FIXTURE_TIME } from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { breakSettingsMigration } from "./054-break-settings.js";

afterEach(cleanUpTestEnvironment);

const SETTINGS: Insertable<ChannelBreakSettingsTable> = {
  channel_id: channelFixture.id,
  clock_alignment: "never",
  commercials_air: "between_shows_only",
  ads_in_shows: "normal",
  ads_in_movies: "heavy",
  movie_breaks: "before_and_after_only",
  longest_break_minutes: 10,
  infomercial_start_minute: 120,
  infomercial_end_minute: 300,
  hide_infomercial_titles: 0,
  created_at: FIXTURE_TIME,
  updated_at: FIXTURE_TIME,
};

/** Opens a migrated database holding the fixture channel, without settings. */
async function seeded() {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  // Typed loosely, since most rows here deliberately break a column.
  const insert = (override: object = {}) =>
    db
      .insertInto("channel_break_settings")
      .values({ ...SETTINGS, ...override })
      .execute();
  return { db, insert };
}

describe("054_break_settings", () => {
  it("drops the settings on down and leaves channels without any on up", async () => {
    const { db, insert } = await seeded();
    await insert();
    const legacy = db as Kysely<unknown>;

    await breakSettingsMigration.down?.(legacy);
    await breakSettingsMigration.up(legacy);

    await expect(
      db.selectFrom("channel_break_settings").selectAll().execute(),
    ).resolves.toEqual([]);
    await expect(
      db.selectFrom("channels").selectAll().execute(),
    ).resolves.toEqual([channelFixture]);
  });

  it("holds one row per channel", async () => {
    const { insert } = await seeded();
    await insert();

    await expect(insert({ ads_in_shows: "light" })).rejects.toThrow(
      /UNIQUE constraint/,
    );
  });

  it.each([
    { clock_alignment: "sometimes" },
    { commercials_air: "never" },
    { ads_in_shows: "none" },
    { ads_in_movies: "none" },
    { movie_breaks: "before_only" },
    { longest_break_minutes: 0 },
    { longest_break_minutes: 11 },
    { longest_break_minutes: 2.5 },
    { created_at: 1.5 },
    { updated_at: -1 },
  ])("refuses %o", async (override) => {
    const { insert } = await seeded();

    await expect(insert(override)).rejects.toThrow(/CHECK constraint/);
  });

  it("refuses settings for an unknown channel", async () => {
    const { insert } = await seeded();

    await expect(insert({ channel_id: "missing" })).rejects.toThrow(
      /FOREIGN KEY constraint/,
    );
  });
});
