import type { PlayoutEntry } from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import { currentLoudness } from "../../break-scan/loudness/current-loudness.js";
import { fromNullableSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import {
  SOURCE_FACT_COLUMNS,
  toSourceFacts,
} from "../../media-items/persistence/source-fact-columns.js";
import {
  SOURCE_HINT_COLUMNS,
  toSourceHints,
} from "../../source-hints/source-hint-columns.js";

/** A media item's title and the facts playout needs about its file. */
type TitledMedia = Pick<PlayoutEntry, "title" | "media">;

/**
 * Reads what playout needs to know about the given media items, by ID: the
 * programs and the clips of a read alike, in its own snapshot.
 */
export async function readPlayoutMedia(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
): Promise<Map<string, TitledMedia>> {
  const rows = await trx
    .selectFrom("media_items as items")
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .leftJoin(
      "media_item_source_hints",
      "media_item_source_hints.media_item_id",
      "items.id",
    )
    .select([
      "items.id",
      "items.title",
      "items.path",
      "items.status",
      "items.duration_ms",
      "items.has_audio",
      "items.has_video",
      ...SOURCE_FACT_COLUMNS,
      ...SOURCE_HINT_COLUMNS,
    ])
    .select(currentLoudness().as("loudness_lufs"))
    .where("items.id", "in", jsonIdList(mediaItemIds))
    .execute();
  return new Map(
    rows.map((row) => [
      row.id,
      {
        title: row.title,
        media: {
          path: row.path,
          status: row.status,
          durationMs: row.duration_ms,
          hasAudio: fromNullableSqliteBoolean(row.has_audio),
          hasVideo: fromNullableSqliteBoolean(row.has_video),
          sourceFacts: toSourceFacts(row),
          sourceHints: toSourceHints(row),
          loudnessLufs: row.loudness_lufs,
        },
      },
    ]),
  );
}
