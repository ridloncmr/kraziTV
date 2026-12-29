import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

// Inlined as SQL text because SQLite DDL cannot take bound parameters.
const MAX_SAFE_INTEGER = sql.raw(String(Number.MAX_SAFE_INTEGER));

export const breakSettingsMigration: Migration = {
  // Stores each channel's break settings (breaks and branding spec 0004), gone
  // with its channel. A channel without a row has the defaults, so existing
  // channels need no backfill.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table channel_break_settings (
      channel_id text not null primary key
        references channels(id) on delete cascade,
      clock_alignment text not null,
      commercials_air text not null,
      ads_in_shows text not null,
      ads_in_movies text not null,
      movie_breaks text not null,
      longest_break_minutes integer not null,
      created_at integer not null,
      updated_at integer not null,
      constraint channel_break_settings_clock_alignment_known
        check (clock_alignment in
          ('every_couple_of_hours', 'every_show', 'never')),
      constraint channel_break_settings_commercials_air_known
        check (commercials_air in
          ('during_and_between_shows', 'between_shows_only')),
      constraint channel_break_settings_ads_in_shows_known
        check (ads_in_shows in ('light', 'normal', 'heavy')),
      constraint channel_break_settings_ads_in_movies_known
        check (ads_in_movies in ('light', 'normal', 'heavy')),
      constraint channel_break_settings_movie_breaks_known
        check (movie_breaks in ('throughout', 'before_and_after_only')),
      constraint channel_break_settings_longest_break_minutes_range
        check (typeof(longest_break_minutes) = 'integer'
          and longest_break_minutes between 1 and 10),
      constraint channel_break_settings_created_at_safe_integer
        check (typeof(created_at) = 'integer'
          and created_at between 0 and ${MAX_SAFE_INTEGER}),
      constraint channel_break_settings_updated_at_safe_integer
        check (typeof(updated_at) = 'integer'
          and updated_at between 0 and ${MAX_SAFE_INTEGER})
    )`.execute(db);
  },

  // Drops the settings; every channel returns to the defaults.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropTable("channel_break_settings").execute();
  },
};
