import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const infomercialBlocksMigration: Migration = {
  // Marks the blocks the infomercial window aired (breaks and branding spec
  // 0005). Such a block names no assignment and no reservation, and neither does
  // a turn whose assignment was deleted, so only the mark tells them apart.
  // Every existing block is from before infomercials aired. How far a channel
  // has played through its infomercials goes in `channel_clip_progress`, which
  // already has a row for each cycle an entry moved.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table programming_blocks
      add column infomercial_window integer not null default 0
        constraint programming_blocks_infomercial_window_boolean
        check (infomercial_window in (0, 1))`.execute(db);
  },

  // Drops the mark; the window's blocks then read as turns of a deleted show.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("programming_blocks")
      .dropColumn("infomercial_window")
      .execute();
  },
};
