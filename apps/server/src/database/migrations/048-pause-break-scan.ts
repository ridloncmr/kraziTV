import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

import { runImmediateTransaction } from "../writes/immediate-transaction.js";

export const pauseBreakScanMigration: Migration = {
  // Remembers that the owner paused the checks for breaks (breaks and branding
  // spec 0001), so a pause lasts through a restart. An upgraded server starts
  // unpaused, as a new one does. It also remembers whether a request is for a
  // file whose own chapter marks are enough: every one stored before asked for
  // its file outright, so those are.
  // One transaction, as 038 explains, so a stop partway leaves nothing behind.
  async up(db: Kysely<unknown>): Promise<void> {
    await runImmediateTransaction(db, async (trx) => {
      await sql`alter table server_settings
      add column break_scan_paused integer not null default 0
      constraint server_settings_break_scan_paused_boolean
      check (break_scan_paused in (0, 1))`.execute(trx);
      await sql`alter table media_break_requests
      add column includes_chapter_marks integer not null default 1
      constraint media_break_requests_includes_chapter_marks_boolean
      check (includes_chapter_marks in (0, 1))`.execute(trx);
    });
  },

  // Drops both; a later upgrade starts unpaused and checks all that was asked for.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("media_break_requests")
      .dropColumn("includes_chapter_marks")
      .execute();
    await db.schema
      .alterTable("server_settings")
      .dropColumn("break_scan_paused")
      .execute();
  },
};
