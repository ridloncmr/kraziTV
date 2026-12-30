import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { FIXTURE_TIME } from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { infomercialWindowMigration } from "./057-infomercial-window.js";

afterEach(cleanUpTestEnvironment);

/** What an owner had chosen before the window existed; none is a default. */
const EARLIER = {
  channel_id: channelFixture.id,
  clock_alignment: "never",
  commercials_air: "between_shows_only",
  ads_in_shows: "normal",
  ads_in_movies: "heavy",
  movie_breaks: "before_and_after_only",
  longest_break_minutes: 10,
  created_at: FIXTURE_TIME,
  updated_at: FIXTURE_TIME + 1,
} as const;

const WINDOW = {
  infomercial_start_minute: 1380,
  infomercial_end_minute: 0,
  hide_infomercial_titles: 1,
};

/** Opens a migrated database whose one channel has saved settings. */
async function seeded() {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  await db
    .insertInto("channel_break_settings")
    .values({ ...EARLIER, ...WINDOW })
    .execute();
  return {
    db,
    read: () =>
      db
        .selectFrom("channel_break_settings")
        .selectAll()
        .executeTakeFirstOrThrow(),
  };
}

describe("057_infomercial_window", () => {
  it("gives settings saved before it 2 AM to 5 AM and shown titles, and keeps the rest", async () => {
    const { db, read } = await seeded();
    const legacy = db as Kysely<unknown>;

    await infomercialWindowMigration.down?.(legacy);
    await expect(read()).resolves.toEqual(EARLIER);

    await infomercialWindowMigration.up(legacy);
    await expect(read()).resolves.toEqual({
      ...EARLIER,
      infomercial_start_minute: 120,
      infomercial_end_minute: 300,
      hide_infomercial_titles: 0,
    });
  });

  it.each([
    { infomercial_start_minute: -1 },
    { infomercial_start_minute: 1440 },
    { infomercial_start_minute: 90.5 },
    { infomercial_end_minute: -1 },
    { infomercial_end_minute: 1440 },
    { infomercial_end_minute: 90.5 },
    // Whichever end moves onto the other.
    { infomercial_start_minute: 0 },
    { infomercial_end_minute: 1380 },
    { hide_infomercial_titles: 2 },
  ])("refuses %o", async (values) => {
    const { db, read } = await seeded();

    await expect(
      db.updateTable("channel_break_settings").set(values).execute(),
    ).rejects.toThrow(/CHECK constraint/);
    await expect(read()).resolves.toMatchObject(WINDOW);
  });
});
