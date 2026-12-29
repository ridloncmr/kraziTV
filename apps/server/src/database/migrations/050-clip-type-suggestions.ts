import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const clipTypeSuggestionsMigration: Migration = {
  // Remembers the files whose suggested type the owner declined (breaks and
  // branding spec 0002), so no later scan asks about them again. Suggestions
  // themselves are worked out from the catalog on request and never stored.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table clip_type_suggestion_decisions (
        media_item_id text not null primary key
          references media_items(id) on delete cascade,
        declined_at integer not null,
        constraint clip_type_suggestion_decisions_declined_at
          check (typeof(declined_at) = 'integer' and declined_at >= 0)
      )`.execute(db);
  },

  // Drops every decline, so each suggestion is offered again.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropTable("clip_type_suggestion_decisions").execute();
  },
};
