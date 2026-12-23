import type { Insertable, Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { ChannelBroadcastProfileTable } from "../schema/channel-broadcast-profile-table.js";
import { FIXTURE_TIME } from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { broadcastProfilesMigration } from "./039-broadcast-profiles.js";

afterEach(cleanUpTestEnvironment);

const PROFILE: Insertable<ChannelBroadcastProfileTable> = {
  channel_id: channelFixture.id,
  size_mode: "fixed",
  ceiling: 720,
  quality: "better",
  effort: "low",
  deinterlace: "always",
  narrow_aspect: "pillarbox",
  sound: "stereo",
  created_at: FIXTURE_TIME,
  updated_at: FIXTURE_TIME,
};

/** Opens a migrated database holding the fixture channel, without a profile. */
async function seeded() {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  return db;
}

describe("039_broadcast_profiles", () => {
  it("drops the profiles on down and leaves channels without one on up", async () => {
    const db = await seeded();
    await db.insertInto("channel_broadcast_profiles").values(PROFILE).execute();
    const legacy = db as Kysely<unknown>;

    await broadcastProfilesMigration.down?.(legacy);
    await broadcastProfilesMigration.up(legacy);

    await expect(
      db.selectFrom("channel_broadcast_profiles").selectAll().execute(),
    ).resolves.toEqual([]);
    await expect(
      db.selectFrom("channels").selectAll().execute(),
    ).resolves.toEqual([channelFixture]);
  });

  it.each([1440, 2160] as const)(
    "accepts the hardware ceiling %i",
    async (ceiling) => {
      const db = await seeded();

      await db
        .insertInto("channel_broadcast_profiles")
        .values({ ...PROFILE, ceiling })
        .execute();

      await expect(
        db.selectFrom("channel_broadcast_profiles").selectAll().execute(),
      ).resolves.toEqual([{ ...PROFILE, ceiling }]);
    },
  );

  it.each([
    { size_mode: "native" },
    { ceiling: 576 },
    { quality: "best" },
    { effort: "slow" },
    { deinterlace: "auto" },
    { narrow_aspect: "stretch" },
    { created_at: 1.5 },
    { updated_at: -1 },
  ])("refuses %o", async (override) => {
    const db = await seeded();

    await expect(
      db
        .insertInto("channel_broadcast_profiles")
        // Typed as the valid row, since the override deliberately breaks it.
        .values({ ...PROFILE, ...(override as object) })
        .execute(),
    ).rejects.toThrow(/CHECK constraint/);
  });

  it("refuses a profile for an unknown channel", async () => {
    const db = await seeded();

    await expect(
      db
        .insertInto("channel_broadcast_profiles")
        .values({ ...PROFILE, channel_id: "missing" })
        .execute(),
    ).rejects.toThrow(/FOREIGN KEY constraint/);
  });
});
