import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const videoEncoderMigration: Migration = {
  // Stores whether programs may encode on the graphics chip (broadcast
  // profiles spec 0004). An upgraded server starts on `auto`, as a new one
  // does, so owners get hardware encoding without looking for it.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table server_settings
      add column video_encoder text not null default 'auto'
      constraint server_settings_video_encoder_known
      check (video_encoder in ('auto', 'software'))`.execute(db);
  },

  // Drops the choice; a later upgrade starts on `auto` again.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("server_settings")
      .dropColumn("video_encoder")
      .execute();
  },
};
