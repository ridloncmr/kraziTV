import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const infomercialWindowMigration: Migration = {
  // Stores when each channel's infomercials air, in local minutes, and whether
  // the guide hides their titles (breaks and branding spec 0005). A channel
  // that saved its other settings gets the window every channel starts with,
  // 2 AM to 5 AM. The end's own check compares both, so the end is added last.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table channel_break_settings
      add column infomercial_start_minute integer not null default 120
        constraint channel_break_settings_infomercial_start_minute_range
        check (typeof(infomercial_start_minute) = 'integer'
          and infomercial_start_minute between 0 and 1439)`.execute(db);
    await sql`alter table channel_break_settings
      add column infomercial_end_minute integer not null default 300
        constraint channel_break_settings_infomercial_end_minute_range
        check (typeof(infomercial_end_minute) = 'integer'
          and infomercial_end_minute between 0 and 1439
          and infomercial_end_minute <> infomercial_start_minute)`.execute(db);
    await sql`alter table channel_break_settings
      add column hide_infomercial_titles integer not null default 0
        constraint channel_break_settings_hide_infomercial_titles_boolean
        check (hide_infomercial_titles in (0, 1))`.execute(db);
  },

  // Drops the window and the choice. The end goes before the start its check names.
  async down(db: Kysely<unknown>): Promise<void> {
    for (const column of [
      "hide_infomercial_titles",
      "infomercial_end_minute",
      "infomercial_start_minute",
    ]) {
      await db.schema
        .alterTable("channel_break_settings")
        .dropColumn(column)
        .execute();
    }
  },
};
