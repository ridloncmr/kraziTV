import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

import { runImmediateTransaction } from "../writes/immediate-transaction.js";

export const quickLookMigration: Migration = {
  // Remembers the files the owner deleted, since a purge removes their rows
  // and the quick look would call them new (spec 0013), and whether the daily
  // look runs, which it does on an upgraded server as on a new one. Entries go
  // with their root.
  // One transaction, as 038 explains, so a stop partway leaves nothing behind.
  async up(db: Kysely<unknown>): Promise<void> {
    await runImmediateTransaction(db, async (trx) => {
      await sql`create table deleted_media_files (
      media_root_id text not null references media_roots(id) on delete cascade,
      path_key text not null,
      constraint deleted_media_files_primary_key
        primary key (media_root_id, path_key)
    )`.execute(trx);
      await sql`alter table server_settings
      add column daily_look integer not null default 1
      constraint server_settings_daily_look_boolean
      check (daily_look in (0, 1))`.execute(trx);
    });
  },

  // Drops the setting and the deleted files; a later upgrade starts with the
  // look on and no deleted files remembered.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("server_settings")
      .dropColumn("daily_look")
      .execute();
    await db.schema.dropTable("deleted_media_files").execute();
  },
};
