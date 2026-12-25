import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

export const savedProbesMigration: Migration = {
  // Keeps the probe results of a scan that has not committed, apart from
  // media_items, so a stopped scan can resume without changing the catalog.
  // Results go with their root.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table saved_probes (
      media_root_id text not null references media_roots(id) on delete cascade,
      path_key text not null,
      source_facts_version integer not null,
      result text not null,
      constraint saved_probes_primary_key primary key (media_root_id, path_key),
      constraint saved_probes_result_json check (json_valid(result))
    )`.execute(db);
  },

  // Drops the saved results; an unfinished scan starts over.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropTable("saved_probes").execute();
  },
};
