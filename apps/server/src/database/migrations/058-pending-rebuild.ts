import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const pendingRebuildMigration: Migration = {
  // Remembers that an input change was saved and this channel's schedule has
  // still to be rebuilt from it, so a stop in between cannot leave the channel on
  // its old schedule, and which entry the owner chose to stop, so acting on it
  // late stops no other. Every channel starts with nothing waiting. The entry is
  // no foreign key: once it has ended a purge may delete it.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table channel_schedule_states
      add column pending_rebuild text
        constraint channel_schedule_states_pending_rebuild_kind
        check (pending_rebuild in ('regenerate', 'interrupt'))`.execute(db);
    await sql`alter table channel_schedule_states
      add column pending_interrupt_entry_id text
        constraint channel_schedule_states_pending_interrupt_entry
        check ((pending_interrupt_entry_id is not null)
          = (pending_rebuild is 'interrupt'))`.execute(db);
  },

  // Drops the note, the entry before the kind its check names; a schedule still
  // waiting then stays as it is.
  async down(db: Kysely<unknown>): Promise<void> {
    for (const column of ["pending_interrupt_entry_id", "pending_rebuild"]) {
      await db.schema
        .alterTable("channel_schedule_states")
        .dropColumn(column)
        .execute();
    }
  },
};
