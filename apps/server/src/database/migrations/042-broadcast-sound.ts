import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const broadcastSoundMigration: Migration = {
  // Stores whether a channel airs in stereo or 5.1 (broadcast profiles spec
  // 0006). A profile saved before this stays in stereo, as it always aired.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table channel_broadcast_profiles
      add column sound text not null default 'stereo'
      constraint channel_broadcast_profiles_sound_known
      check (sound in ('stereo', 'surround'))`.execute(db);
  },

  // Drops the choice; every channel airs in stereo again.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("channel_broadcast_profiles")
      .dropColumn("sound")
      .execute();
  },
};
