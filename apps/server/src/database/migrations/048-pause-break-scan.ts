import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const pauseBreakScanMigration: Migration = {
  // Remembers that the owner paused the checks for breaks (breaks and branding
  // spec 0001), so a pause lasts through a restart. An upgraded server starts
  // unpaused, as a new one does.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table server_settings
      add column break_scan_paused integer not null default 0
      constraint server_settings_break_scan_paused_boolean
      check (break_scan_paused in (0, 1))`.execute(db);
  },

  // Drops the setting; a later upgrade starts unpaused.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("server_settings")
      .dropColumn("break_scan_paused")
      .execute();
  },
};
