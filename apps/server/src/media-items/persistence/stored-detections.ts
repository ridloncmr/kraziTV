import type { StoredDetection } from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { SOURCE_FACTS_VERSION } from "./source-fact-columns.js";

/**
 * Reads what earlier scans of one root detected about interlacing, by path key,
 * so a rescan decodes only new and changed files. An item is left out when the
 * scan must look again: its decode failed, its facts are from another version,
 * its header answered instead, or no video block was stored. A removed item a
 * scan rediscovers starts afresh (spec 0010).
 */
export async function findStoredDetections(
  db: Kysely<DatabaseSchema>,
  rootId: string,
): Promise<Map<string, StoredDetection>> {
  const rows = await db
    .selectFrom("media_items")
    .select([
      "path_key",
      "video_field_order as fieldOrder",
      "probed_file_size as fileSize",
      "probed_file_modified_at as fileModifiedAt",
    ])
    .where("media_root_id", "=", rootId)
    .where("removed_at", "is", null)
    .where("source_facts_version", "=", SOURCE_FACTS_VERSION)
    .where("video_codec", "is not", null)
    .where((eb) =>
      eb.or([
        eb("video_field_order_source", "is", null),
        eb("video_field_order_source", "=", "detected"),
      ]),
    )
    .where("probed_file_size", "is not", null)
    .where("probed_file_modified_at", "is not", null)
    .$narrowType<{ fileSize: number; fileModifiedAt: number }>()
    .execute();
  return new Map(
    rows.map(({ path_key, ...detection }) => [path_key, detection]),
  );
}
