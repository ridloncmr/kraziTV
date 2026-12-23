import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

// Inlined as SQL text because SQLite DDL cannot take bound parameters. Each
// migration keeps its own copy so committed history never shifts under a shared edit.
const MAX_SAFE_INTEGER = sql.raw(String(Number.MAX_SAFE_INTEGER));

export const broadcastProfilesMigration: Migration = {
  // Stores each channel's broadcast profile, gone with its channel. A channel
  // without a row has the defaults, so existing channels need no backfill. The
  // ceiling already allows the heights only hardware encoding offers, because
  // widening a check later would rebuild the table.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table channel_broadcast_profiles (
      channel_id text primary key references channels(id) on delete cascade,
      size_mode text not null,
      ceiling integer not null,
      quality text not null,
      effort text not null,
      deinterlace text not null,
      narrow_aspect text not null,
      created_at integer not null,
      updated_at integer not null,
      constraint channel_broadcast_profiles_size_mode_known
        check (size_mode in ('auto', 'fixed')),
      constraint channel_broadcast_profiles_ceiling_known
        check (ceiling in (480, 720, 1080, 1440, 2160)),
      constraint channel_broadcast_profiles_quality_known
        check (quality in ('better', 'normal', 'smaller')),
      constraint channel_broadcast_profiles_effort_known
        check (effort in ('low', 'medium', 'high', 'highest')),
      constraint channel_broadcast_profiles_deinterlace_known
        check (deinterlace in ('when_needed', 'never', 'always')),
      constraint channel_broadcast_profiles_narrow_aspect_known
        check (narrow_aspect in ('native', 'pillarbox')),
      constraint channel_broadcast_profiles_created_at_safe_integer
        check (typeof(created_at) = 'integer'
          and created_at between 0 and ${MAX_SAFE_INTEGER}),
      constraint channel_broadcast_profiles_updated_at_safe_integer
        check (typeof(updated_at) = 'integer'
          and updated_at between 0 and ${MAX_SAFE_INTEGER})
    )`.execute(db);
  },

  // Drops the profiles; every channel returns to the defaults.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropTable("channel_broadcast_profiles").execute();
  },
};
