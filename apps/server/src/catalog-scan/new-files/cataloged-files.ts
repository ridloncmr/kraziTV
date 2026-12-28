import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";

/** What the catalog knows about one file the owner has not deleted. */
interface CatalogedFile {
  missing: boolean;
  /**
   * The file's state when it was probed; null when nothing was stored or its
   * last probe failed.
   */
  fileSize: number | null;
  fileModifiedAt: number | null;
}

/** One root's files by path key: those cataloged, and those the owner deleted. */
export interface CatalogedFiles {
  cataloged: ReadonlyMap<string, CatalogedFile>;
  deleted: ReadonlySet<string>;
}

/**
 * Reads what a root's listing is compared with. An item's `removed_at` marks a
 * deleted file until a purge drops its row, and `deleted_media_files` after
 * that. Items are read first, so a file deleted and purged between the two
 * reads is still found in the second. A failed probe leaves the state of the
 * last good one in the row, which is left out here: it would report a changed
 * file that cannot be read as changed forever.
 */
export async function readCatalogedFiles(
  db: Kysely<DatabaseSchema>,
  rootId: string,
): Promise<CatalogedFiles> {
  const items = await db
    .selectFrom("media_items")
    .select([
      "path_key",
      "status",
      "removed_at",
      "probed_file_size as fileSize",
      "probed_file_modified_at as fileModifiedAt",
    ])
    .where("media_root_id", "=", rootId)
    .execute();
  const deletions = await db
    .selectFrom("deleted_media_files")
    .select("path_key")
    .where("media_root_id", "=", rootId)
    .execute();

  const cataloged = new Map<string, CatalogedFile>();
  const deleted = new Set(deletions.map(({ path_key }) => path_key));
  for (const item of items) {
    if (item.removed_at !== null) {
      deleted.add(item.path_key);
      continue;
    }
    const probeFailed = item.status === "probe_failed";
    cataloged.set(item.path_key, {
      missing: item.status === "missing",
      fileSize: probeFailed ? null : item.fileSize,
      fileModifiedAt: probeFailed ? null : item.fileModifiedAt,
    });
  }
  return { cataloged, deleted };
}
