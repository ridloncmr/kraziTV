import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

// Inlined as SQL text because SQLite DDL cannot take bound parameters. Each
// migration keeps its own copy so committed history never shifts under a shared edit.
const MAX_SAFE_INTEGER = sql.raw(String(Number.MAX_SAFE_INTEGER));

export const sourceHintsMigration: Migration = {
  // Stores the owner's source hints apart from media_items, whose facts scans
  // replace, and gone with their item. A row that hints nothing is refused, so
  // having a row is what makes an item hinted.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table media_item_source_hints (
      media_item_id text primary key references media_items(id) on delete cascade,
      interlaced integer,
      shape text,
      play_safe integer not null,
      created_at integer not null,
      updated_at integer not null,
      constraint media_item_source_hints_interlaced_boolean
        check (interlaced is null or interlaced in (0, 1)),
      constraint media_item_source_hints_shape_known
        check (shape is null or shape in ('4:3', '16:9')),
      constraint media_item_source_hints_play_safe_boolean
        check (play_safe in (0, 1)),
      constraint media_item_source_hints_not_empty
        check (interlaced is not null or shape is not null or play_safe = 1),
      constraint media_item_source_hints_created_at_safe_integer
        check (typeof(created_at) = 'integer'
          and created_at between 0 and ${MAX_SAFE_INTEGER}),
      constraint media_item_source_hints_updated_at_safe_integer
        check (typeof(updated_at) = 'integer'
          and updated_at between 0 and ${MAX_SAFE_INTEGER})
    )`.execute(db);
  },

  // Drops the hints; every item returns to its scanned facts.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropTable("media_item_source_hints").execute();
  },
};
