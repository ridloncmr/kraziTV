import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

import { runImmediateTransaction } from "../writes/immediate-transaction.js";

export const mediaChaptersMigration: Migration = {
  // Stores each file's chapter marks (breaks and branding spec 0001). The
  // version stays null on every item already cataloged, so a file whose
  // chapters were never read is told apart from one that has none. The key
  // holds a position, not the instant, because a file may mark one instant
  // twice.
  // One transaction, as 038 explains, so a stop partway leaves nothing behind.
  async up(db: Kysely<unknown>): Promise<void> {
    await runImmediateTransaction(db, async (trx) => {
      await sql`create table media_chapters (
      media_item_id text not null references media_items(id) on delete cascade,
      position integer not null,
      start_ms integer not null,
      title text,
      constraint media_chapters_primary_key
        primary key (media_item_id, position),
      constraint media_chapters_start_ms
        check (typeof(start_ms) = 'integer' and start_ms >= 0)
    )`.execute(trx);
      await sql`alter table media_items
      add column chapters_version integer`.execute(trx);
    });
  },

  // Drops the chapters and their versions; the next scans read them again.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("media_items")
      .dropColumn("chapters_version")
      .execute();
    await db.schema.dropTable("media_chapters").execute();
  },
};
