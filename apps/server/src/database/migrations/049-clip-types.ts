import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

const KNOWN_TYPES = sql.raw(
  "('show', 'commercial', 'filler', 'promo', 'bumper', 'station_id', 'infomercial')",
);

export const clipTypesMigration: Migration = {
  // Stores what the owner says a folder or a file is for (breaks and branding
  // spec 0002). A file also keeps the type that comes of both, so lists can
  // filter and count by it. No folder is typed yet, so every file is a show.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table media_folder_types (
        media_root_id text not null references media_roots(id) on delete cascade,
        path text not null,
        path_key text not null,
        clip_type text not null,
        constraint media_folder_types_primary_key
          primary key (media_root_id, path_key),
        constraint media_folder_types_clip_type_known
          check (clip_type in ${KNOWN_TYPES})
      )`.execute(db);
    await sql`alter table media_items add column clip_type text
        constraint media_items_clip_type_known
        check (clip_type in ${KNOWN_TYPES})`.execute(db);
    await sql`alter table media_items
        add column effective_clip_type text not null default 'show'
        constraint media_items_effective_clip_type_known
        check (effective_clip_type in ${KNOWN_TYPES})`.execute(db);
  },

  // Drops every type the owner set, which nothing can work out again.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema
      .alterTable("media_items")
      .dropColumn("effective_clip_type")
      .execute();
    await db.schema.alterTable("media_items").dropColumn("clip_type").execute();
    await db.schema.dropTable("media_folder_types").execute();
  },
};
