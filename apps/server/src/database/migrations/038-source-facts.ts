import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

import { runImmediateTransaction } from "../writes/immediate-transaction.js";

const COLUMNS = [
  ["video_codec", "text"],
  ["video_profile", "text"],
  ["video_level", "integer"],
  ["video_width", "integer"],
  ["video_height", "integer"],
  ["video_sar_num", "integer"],
  ["video_sar_den", "integer"],
  ["video_pixel_format", "text"],
  ["video_frame_rate_num", "integer"],
  ["video_frame_rate_den", "integer"],
  ["audio_codec", "text"],
  ["audio_channels", "integer"],
  ["audio_sample_rate", "integer"],
  ["audio_channel_layout", "text"],
  ["subtitle_tracks", "text"],
  ["probed_file_size", "integer"],
  ["probed_file_modified_at", "integer"],
  ["source_facts_version", "integer"],
] as const;

export const sourceFactsMigration: Migration = {
  // Stores what ffprobe reports about each file's picture, sound, and subtitle
  // tracks. Items cataloged earlier keep null, including a null facts version,
  // until their next scan probes them again.
  // Kysely runs SQLite migrations without a transaction, so this one opens its
  // own, or a stop partway would block every later start. It is not Kysely's
  // transaction, which hides that the disk is full: SQLite may already have
  // rolled back then, and Kysely reports its own failed rollback instead.
  async up(db: Kysely<unknown>): Promise<void> {
    await runImmediateTransaction(db, async (trx) => {
      for (const [name, type] of COLUMNS) {
        await trx.schema
          .alterTable("media_items")
          .addColumn(name, type)
          .execute();
      }
      await sql`alter table media_items add column video_field_order text
      constraint media_items_video_field_order_known
      check (video_field_order in ('progressive', 'interlaced'))`.execute(trx);
      await sql`alter table media_items add column video_field_order_source text
      constraint media_items_video_field_order_source_known
      check (video_field_order_source in ('header', 'detected'))`.execute(trx);
    });
  },

  // Drops the facts; a scan after migrating up again reads them back.
  async down(db: Kysely<unknown>): Promise<void> {
    for (const name of [
      "video_field_order_source",
      "video_field_order",
      ...COLUMNS.map(([column]) => column),
    ]) {
      await db.schema.alterTable("media_items").dropColumn(name).execute();
    }
  },
};
