import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const breakEditsMigration: Migration = {
  // Stores the break points the owner added and removed (breaks and branding
  // spec 0001), apart from the evidence, so no check can touch them. The scan
  // row gains the size and time the file had when they were last edited, which
  // show that it has changed since without a catalog scan having to mark it.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table media_break_edits (
      media_item_id text not null references media_items(id) on delete cascade,
      instant_ms integer not null,
      action text not null,
      constraint media_break_edits_primary_key
        primary key (media_item_id, instant_ms),
      constraint media_break_edits_instant_ms
        check (typeof(instant_ms) = 'integer' and instant_ms >= 0),
      constraint media_break_edits_action_known
        check (action in ('added', 'removed'))
    )`.execute(db);
    await sql`alter table media_break_scans
      add column edited_file_size integer`.execute(db);
    await sql`alter table media_break_scans
      add column edited_file_modified_at integer`.execute(db);
  },

  // Drops the owner's edits, which nothing can work out again.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("media_break_scans")
      .dropColumn("edited_file_modified_at")
      .execute();
    await db.schema
      .alterTable("media_break_scans")
      .dropColumn("edited_file_size")
      .execute();
    await db.schema.dropTable("media_break_edits").execute();
  },
};
