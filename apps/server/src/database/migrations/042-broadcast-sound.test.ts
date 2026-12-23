import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { BroadcastProfileRepository } from "../../broadcast-profiles/broadcast-profile-repository.js";
import { savedProfileFixture } from "../../testing/broadcast-profile-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { broadcastSoundMigration } from "./042-broadcast-sound.js";

afterEach(cleanUpTestEnvironment);

/** Opens a migrated database whose fixture channel has a saved surround profile. */
async function seeded() {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  const profiles = new BroadcastProfileRepository(db);
  await profiles.save(channelFixture.id, savedProfileFixture);
  return { db, profiles };
}

describe("042_broadcast_sound", () => {
  it("starts a saved profile on stereo and keeps its other settings", async () => {
    const { db, profiles } = await seeded();
    const legacy = db as Kysely<unknown>;
    await broadcastSoundMigration.down?.(legacy);

    await broadcastSoundMigration.up(legacy);

    await expect(profiles.read(channelFixture.id)).resolves.toEqual({
      ...savedProfileFixture,
      sound: "stereo",
    });
  });

  it.each(["5.1", null])("refuses the sound %s", async (sound) => {
    const { db } = await seeded();

    await expect(
      db
        .updateTable("channel_broadcast_profiles")
        // Typed as a valid sound, since the value deliberately breaks it.
        .set({ sound: sound as "stereo" })
        .execute(),
    ).rejects.toThrow(/constraint/);
  });
});
