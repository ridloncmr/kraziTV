import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const bumperDirectionMigration: Migration = {
  // Stores whether a bumper leads into a break or back from one (breaks and
  // branding spec 0003). It is the clip's own, so it holds on every channel.
  // Null serves either way, which is what every existing file starts as.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table media_items add column bumper_direction text
        constraint media_items_bumper_direction_known
        check (bumper_direction in ('out', 'in'))`.execute(db);
  },

  // Drops every direction the owner set, which nothing can work out again.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("media_items")
      .dropColumn("bumper_direction")
      .execute();
  },
};
