import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const pendingRebuildMigration: Migration = {
  // Remembers that an input change was saved and this channel's schedule has
  // still to be rebuilt from it, so a stop in between cannot leave the channel on
  // its old schedule. Every channel starts with nothing waiting.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table channel_schedule_states
      add column pending_rebuild text
        constraint channel_schedule_states_pending_rebuild_kind
        check (pending_rebuild in ('regenerate', 'interrupt'))`.execute(db);
  },

  // Drops the note; a schedule still waiting then stays as it is.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("channel_schedule_states")
      .dropColumn("pending_rebuild")
      .execute();
  },
};
