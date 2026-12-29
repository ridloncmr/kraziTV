import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

import { runImmediateTransaction } from "../writes/immediate-transaction.js";

export const breakScansMigration: Migration = {
  // Stores what looking for breaks found in each file, how the last check of it
  // went, and the checks the owner asked for (breaks and branding spec 0001).
  // All go with their item. The evidence has its own table, so a failed check
  // can change a scan row and leave the earlier evidence alone. Its key holds a
  // position, as media_chapters' does.
  // One transaction, as 038 explains, so a stop partway leaves nothing behind.
  async up(db: Kysely<unknown>): Promise<void> {
    await runImmediateTransaction(db, async (trx) => {
      await sql`create table media_break_scans (
      media_item_id text primary key references media_items(id) on delete cascade,
      state text not null,
      probed_file_size integer,
      probed_file_modified_at integer,
      rules_version integer,
      loudness_lufs real,
      finished_at integer,
      took_ms integer,
      tries integer not null default 0,
      failure_reason text,
      no_breaks integer not null default 0,
      constraint media_break_scans_state_known
        check (state in ('unchecked', 'checked', 'failed')),
      constraint media_break_scans_checked_facts
        check (state != 'checked' or (rules_version is not null
          and finished_at is not null and took_ms is not null)),
      constraint media_break_scans_failure_reason
        check ((state = 'failed') = (failure_reason is not null)),
      constraint media_break_scans_tries
        check (typeof(tries) = 'integer' and tries >= 0),
      constraint media_break_scans_no_breaks_boolean
        check (no_breaks in (0, 1))
    )`.execute(trx);
      await sql`create table media_break_candidates (
      media_item_id text not null references media_items(id) on delete cascade,
      position integer not null,
      instant_ms integer not null,
      black_ms integer not null,
      silence_ms integer,
      constraint media_break_candidates_primary_key
        primary key (media_item_id, position),
      constraint media_break_candidates_instant_ms
        check (typeof(instant_ms) = 'integer' and instant_ms >= 0),
      constraint media_break_candidates_black_ms
        check (typeof(black_ms) = 'integer' and black_ms >= 0),
      constraint media_break_candidates_silence_ms
        check (silence_ms is null
          or (typeof(silence_ms) = 'integer' and silence_ms >= 0))
    )`.execute(trx);
      await sql`create table media_break_requests (
      media_item_id text primary key references media_items(id) on delete cascade,
      goes_first integer not null,
      runs_while_paused integer not null,
      requested_at integer not null,
      constraint media_break_requests_goes_first_boolean
        check (goes_first in (0, 1)),
      constraint media_break_requests_runs_while_paused_boolean
        check (runs_while_paused in (0, 1))
    )`.execute(trx);
    });
  },

  // Drops everything found; files would have to be checked again.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropTable("media_break_requests").execute();
    await db.schema.dropTable("media_break_candidates").execute();
    await db.schema.dropTable("media_break_scans").execute();
  },
};
