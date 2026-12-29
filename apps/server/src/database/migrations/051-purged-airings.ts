import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const purgedAiringsMigration: Migration = {
  // Keeps of a channel's history what later schedules need once a purge has
  // deleted its entries. Each programming block counts what its turn lost, so
  // a regeneration continues the turn from all it aired. A block purged before
  // this reads back as having lost nothing, as it did then.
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
    // What each show aired of the files a purge deleted, by content, so the
    // show resumes after another file of it (ADR 0009). The content is a key
    // and not a reference, since it outlives every file.
    await sql`create table purged_airings (
        channel_id text not null
          references channels(id) on delete cascade,
        media_collection_id text not null
          references media_collections(id) on delete cascade,
        playback_mode text not null,
        content_key text not null,
        sequence_number integer not null,
        playback_index integer not null,
        constraint purged_airings_pk primary key
          (channel_id, media_collection_id, playback_mode, content_key),
        constraint purged_airings_sequence_number
          check (typeof(sequence_number) = 'integer' and sequence_number >= 0),
        constraint purged_airings_playback_index
          check (typeof(playback_index) = 'integer' and playback_index >= 0)
      )`.execute(db);
    // Serves the cascade when a collection is deleted.
    await sql`create index purged_airings_media_collection_id
      on purged_airings (media_collection_id)`.execute(db);
  },

  // Drops all three; a turn that lost programs would then run longer, and a
  // show whose files were swapped would go back to one it aired before them.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropTable("purged_airings").execute();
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
