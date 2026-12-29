import { dirname, sep } from "node:path";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Kysely } from "kysely";

import { wouldSearch } from "../../catalog-scan/enrichment/group-lookups.js";
import { readScannedClipTypes } from "../../clip-types/persistence/typed-folders.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import type { RetryItem, RetryScope } from "../contracts.js";
import {
  isFailedLookup,
  isNotLookedUp,
  isRetryable,
} from "../../media-items/persistence/item-conditions.js";
import { isSettledMatch } from "./settled-match.js";

/** Reads metadata match decisions for catalog scans and lookup retries. */
export class MetadataMatchRepository {
  readonly #db: Kysely<DatabaseSchema>;

  // Shares the server's one database handle.
  constructor(db: Kysely<DatabaseSchema>) {
    this.#db = db;
  }

  /**
   * Returns the path keys a scan of a root's `files` must not look up: those
   * whose match decision or corrections settle them, so a rescan of a matched
   * library makes almost no TMDB calls, and every clip and infomercial, new
   * ones included. A removed item is never settled, since rediscovery treats it
   * as new. Types can change before the scan commits, which checks again.
   */
  async findSkippedPathKeys(
    rootId: string,
    files: readonly { path: string; pathKey: string }[],
  ): Promise<Set<string>> {
    const rows = await this.#db
      .selectFrom("media_items")
      .leftJoin(
        "metadata_matches",
        "metadata_matches.media_item_id",
        "media_items.id",
      )
      .select("media_items.path_key")
      .where("media_items.media_root_id", "=", rootId)
      // A removed item a scan rediscovers starts afresh (spec 0010).
      .where("media_items.removed_at", "is", null)
      .where(isSettledMatch)
      .execute();
    const skipped = new Set(rows.map((row) => row.path_key));
    const clipTypeOf = await readScannedClipTypes(this.#db, rootId);
    for (const chunk of parameterChunks(files)) {
      await yieldToEventLoop();
      for (const file of chunk) {
        if (clipTypeOf(file) !== "show") skipped.add(file.pathKey);
      }
    }
    return skipped;
  }

  /**
   * Reads the items a lookup retry covers, in path order, each with the
   * decision it holds now so the retry's commit can tell whether it changed
   * meanwhile. Whatever the decision, every available show with a probed
   * duration is covered, except an extra, which a retry never changes. A clip
   * is never covered, even when the scope names it.
   * An outstanding scope covers only items never looked up or whose last
   * lookup failed, and of those never looked up only the ones a lookup would
   * search for, as each root's not-looked-up count does. Undefined when the
   * scope's item is unknown or removed; an outstanding scope names its root,
   * which the scanner checks.
   */
  async findRetryItems(
    scope: RetryScope,
  ): Promise<{ rootId: string; items: RetryItem[] } | undefined> {
    const anchor =
      scope.scope === "outstanding"
        ? { media_root_id: scope.mediaRootId, path_key: "" }
        : await this.#db
            .selectFrom("media_items")
            .select(["media_root_id", "path_key"])
            .where("id", "=", scope.mediaItemId)
            .where("removed_at", "is", null)
            .executeTakeFirst();
    if (anchor === undefined) return undefined;
    const rows = await this.#db
      .selectFrom("media_items")
      .innerJoin("media_roots", "media_roots.id", "media_items.media_root_id")
      .leftJoin(
        "metadata_matches",
        "metadata_matches.media_item_id",
        "media_items.id",
      )
      .select([
        "media_items.id",
        "media_items.path",
        "media_items.path_key",
        "media_items.duration_ms",
        "media_roots.path as root_path",
        "metadata_matches.state",
        "metadata_matches.looked_up_at",
      ])
      .where("media_items.media_root_id", "=", anchor.media_root_id)
      .where("media_items.removed_at", "is", null)
      .where(isRetryable)
      .$if(scope.scope === "outstanding", (query) =>
        query.where((eb) => eb.or([isNotLookedUp(eb), isFailedLookup(eb)])),
      )
      .$narrowType<{ duration_ms: number }>()
      .orderBy("media_items.path_key")
      .execute();
    // Path keys are native and normalized, so a folder is a key prefix.
    const folder = `${dirname(anchor.path_key)}${sep}`;
    return {
      rootId: anchor.media_root_id,
      items: rows
        .filter((row) =>
          scope.scope === "item"
            ? row.id === scope.mediaItemId
            : scope.scope === "outstanding"
              ? row.state !== null || wouldSearch(row.root_path, row.path)
              : row.path_key.startsWith(folder),
        )
        .map((row) => ({
          id: row.id,
          path: row.path,
          pathKey: row.path_key,
          durationMs: row.duration_ms,
          read:
            row.state === null
              ? null
              : { state: row.state, lookedUpAt: row.looked_up_at },
        })),
    };
  }
}
