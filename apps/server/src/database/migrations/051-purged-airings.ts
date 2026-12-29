import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const purgedAiringsMigration: Migration = {
  // Counts on each programming block what a purge deleted of its turn, so a
  // regeneration after it continues the turn from all it aired. A block
  // purged before this reads back as having lost nothing, as it did then.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table programming_blocks
      add column purged_programs integer not null default 0
      constraint programming_blocks_purged_programs
      check (typeof(purged_programs) = 'integer' and purged_programs >= 0)`.execute(
      db,
    );
    await sql`alter table programming_blocks
      add column purged_ms integer not null default 0
      constraint programming_blocks_purged_ms
      check (typeof(purged_ms) = 'integer' and purged_ms >= 0)`.execute(db);
  },

  // Drops both; a turn that lost programs would then run longer.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("programming_blocks")
      .dropColumn("purged_ms")
      .execute();
    await db.schema
      .alterTable("programming_blocks")
      .dropColumn("purged_programs")
      .execute();
  },
};
