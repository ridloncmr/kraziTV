import { currentPathPlatform, mediaPathSegments } from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { CollectionCriterion } from "../contracts.js";
import {
  groupFallbackName,
  listCatalogGroups,
} from "../criteria/catalog-groups.js";
import { criterionKey } from "../criteria/collection-criterion.js";
import { readMatchableItems } from "../criteria/matchable-items.js";

/**
 * Names what each criterion matches on, keyed by `criterionKey`, so a card
 * can show its basis without the browser knowing TMDB IDs. A series or
 * franchise is named by the same effective facts and rule as its picker, so
 * a card and the picker never disagree, or by its TMDB ID once no cataloged
 * item names it; a tag or genre is named by its own name, and a folder by its
 * path below its media root. Reads only what the given criteria need.
 */
export async function labelCriteria(
  executor: Kysely<DatabaseSchema>,
  criteria: readonly CollectionCriterion[],
): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  const tmdbCriteria = criteria.flatMap((criterion) =>
    "tmdbId" in criterion ? [criterion] : [],
  );
  // A genre is named by itself.
  for (const criterion of criteria) {
    if (criterion.kind === "genre") {
      labels.set(criterionKey(criterion), criterion.name);
    }
  }
  if (tmdbCriteria.length > 0) {
    const items = await readMatchableItems(executor);
    for (const kind of new Set(
      tmdbCriteria.map((criterion) => criterion.kind),
    )) {
      for (const group of listCatalogGroups(kind, items)) {
        labels.set(criterionKey({ kind, tmdbId: group.tmdbId }), group.name);
      }
    }
    for (const criterion of tmdbCriteria) {
      const key = criterionKey(criterion);
      if (!labels.has(key)) {
        labels.set(key, groupFallbackName(criterion.kind, criterion.tmdbId));
      }
    }
  }
  const tagIds = criteria.flatMap((criterion) =>
    criterion.kind === "tag" ? [criterion.tagId] : [],
  );
  if (tagIds.length > 0) {
    const tags = await executor
      .selectFrom("tags")
      .select(["id", "name"])
      .where("id", "in", tagIds)
      .execute();
    for (const tag of tags) {
      labels.set(criterionKey({ kind: "tag", tagId: tag.id }), tag.name);
    }
  }
  const folders = criteria.filter((criterion) => criterion.kind === "folder");
  if (folders.length > 0) {
    const roots = await executor
      .selectFrom("media_roots")
      .select("path")
      .where("removed_at", "is", null)
      .execute();
    const rootPaths = roots.map((root) => root.path);
    for (const folder of folders) {
      labels.set(criterionKey(folder), folderLabel(folder.path, rootPaths));
    }
  }
  return labels;
}

// A folder's path below its closest media root, joined as the path itself is.
// A media root, or a folder no root holds, has only its full path.
function folderLabel(path: string, rootPaths: readonly string[]): string {
  const platform = currentPathPlatform();
  const below = rootPaths
    .flatMap((root) => {
      const segments = mediaPathSegments(root, path, platform);
      return segments === undefined ? [] : [segments];
    })
    .sort((a, b) => a.length - b.length)[0];
  // Every separator is one character, so the joined length measures the path.
  return below === undefined ? path : path.slice(-below.join("/").length);
}
