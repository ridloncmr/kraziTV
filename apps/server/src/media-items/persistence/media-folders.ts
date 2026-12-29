import {
  mediaFolderKey,
  mediaPathSegments,
  type PathPlatform,
} from "@krazitv/media";
import { sql, type Kysely, type SqlBool } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { CatalogFolder, MediaFolderRef } from "../contracts.js";
import { isBelowFolder } from "./item-conditions.js";

/** A folder resolved against its media root, ready to read the files below it. */
interface FoundFolder {
  kind: "found";
  mediaRootId: string;
  rootPath: string;
  path: string;
  pathKey: string;
  keyPrefix: string;
  /** Whether it is the media root itself. */
  isRoot: boolean;
}

/**
 * Resolves a requested folder by its media root's path. Says nothing about
 * whether the folder holds a cataloged file; a removed root reads as unknown.
 */
export async function findMediaFolder(
  executor: Kysely<DatabaseSchema>,
  folder: MediaFolderRef,
  platform: PathPlatform,
): Promise<
  FoundFolder | { kind: "root_not_found" } | { kind: "folder_not_found" }
> {
  const root = await executor
    .selectFrom("media_roots")
    .select("path")
    .where("id", "=", folder.mediaRootId)
    .where("removed_at", "is", null)
    .executeTakeFirst();
  if (root === undefined) return { kind: "root_not_found" };
  const key = mediaFolderKey(root.path, folder.path, platform);
  if (key === undefined) return { kind: "folder_not_found" };
  return {
    kind: "found",
    mediaRootId: folder.mediaRootId,
    rootPath: root.path,
    path: key.path,
    pathKey: key.pathKey,
    keyPrefix: key.keyPrefix,
    isRoot: mediaPathSegments(root.path, key.path, platform) === undefined,
  };
}

/**
 * Lists the folders directly in a folder, in path-key order, each counting its
 * files at every level below. Groups by key, so paths differing only in case
 * are one folder on Windows, and takes the name from a file's own path, since
 * a key has lost its casing.
 */
export async function listSubfolders(
  executor: Kysely<DatabaseSchema>,
  folder: FoundFolder,
  platform: PathPlatform,
): Promise<Omit<CatalogFolder, "clipType">[]> {
  const key = keyBelow(folder);
  const rows = await executor
    .selectFrom("media_items")
    .where((eb) => isBelowFolder(eb, folder))
    .where("media_items.removed_at", "is", null)
    .where(sql<SqlBool>`not (${isDirectlyIn(folder)})`)
    .select((eb) => [
      sql<string>`substr(${key}, 1, instr(${key}, ${separatorOf(folder)}) - 1)`.as(
        "folder_key",
      ),
      eb.fn.min("media_items.path").as("file_path"),
      eb.fn.countAll<number>().as("item_count"),
    ])
    .groupBy("folder_key")
    .orderBy("folder_key")
    .execute();
  const depth =
    mediaPathSegments(folder.rootPath, folder.path, platform)?.length ?? 0;
  return rows.map(({ file_path, item_count }) => {
    const segments =
      mediaPathSegments(folder.rootPath, file_path, platform) ?? [];
    const below = segments.slice(depth + 1).join("/");
    return {
      name: segments[depth],
      // Drops what follows the folder, and the separator before it.
      path: file_path.slice(0, file_path.length - below.length - 1),
      itemCount: item_count,
    };
  });
}

/** True for a file in the folder itself, given one already known to be below it. */
export function isDirectlyIn(folder: { keyPrefix: string }) {
  return sql<SqlBool>`instr(${keyBelow(folder)}, ${separatorOf(folder)}) = 0`;
}

// A file's key past the folder's prefix. SQLite measures the prefix, because
// it counts characters where JavaScript counts UTF-16 units.
function keyBelow({ keyPrefix }: { keyPrefix: string }) {
  return sql<string>`substr(media_items.path_key, length(${keyPrefix}) + 1)`;
}

// Read off the prefix, so the platform's separator is decided in one place.
function separatorOf({ keyPrefix }: { keyPrefix: string }): string {
  return keyPrefix.slice(-1);
}
