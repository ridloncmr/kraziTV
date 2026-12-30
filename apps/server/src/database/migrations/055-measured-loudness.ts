import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";

/** The columns on `media_items` that are null for a file never measured. */
const COLUMNS = [
  ["loudness_lufs", "real"],
  ["loudness_measured_at", "integer"],
  ["loudness_file_size", "integer"],
  ["loudness_file_modified_at", "integer"],
] as const;

export const measuredLoudnessMigration: Migration = {
  // Stores how loud a clip is (breaks and branding spec 0004), so its volume can
  // be matched to the show around it. Beside it is when that was last worked out
  // and which version of the file it is of: a silent clip has no loudness even
  // then, and must not be measured over and over. The tries are those of that
  // version that never ended, so that one which stops kraziTV cannot do it for
  // ever.
  async up(db: Kysely<unknown>): Promise<void> {
    for (const [name, type] of COLUMNS) {
      await db.schema.alterTable("media_items").addColumn(name, type).execute();
    }
    await db.schema
      .alterTable("media_items")
      .addColumn("loudness_tries", "integer", (column) =>
        column.notNull().defaultTo(0),
      )
      .execute();
  },

  // Drops what was measured, which the next look at the clips works out again.
  async down(db: Kysely<unknown>): Promise<void> {
    for (const name of [...COLUMNS.map(([name]) => name), "loudness_tries"]) {
      await db.schema.alterTable("media_items").dropColumn(name).execute();
    }
  },
};
