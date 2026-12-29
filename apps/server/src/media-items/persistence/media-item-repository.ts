import {
  currentPathPlatform,
  resolveFolderClipType,
  type PathPlatform,
} from "@krazitv/media";
import { sql, type Kysely, type Selectable } from "kysely";

import { fromNullableSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { MediaItemTable } from "../../database/schema/media-item-table.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import { filterByBreaks } from "../../break-scan/persistence/filter-by-breaks.js";
import type {
  CatalogDecade,
  MediaFolderPage,
  MediaFolderRef,
  MediaItem,
  MediaItemPage,
  MediaItemQuery,
  RootMatchCounts,
} from "../contracts.js";
import { readTypedFolders } from "../../clip-types/persistence/typed-folders.js";
import { wouldSearch } from "../../catalog-scan/enrichment/group-lookups.js";
import {
  SOURCE_HINT_COLUMNS,
  toSourceHints,
  type JoinedSourceHints,
} from "../../source-hints/source-hint-columns.js";
import {
  effectiveMetadata,
  effectiveReleaseDecade,
  METADATA_COLUMNS,
  type MetadataColumns,
} from "./effective-metadata.js";
import {
  filterConditions,
  hasMatchState,
  isBelowFolder,
  isFailedLookup,
  isNotLookedUp,
  isRetryable,
  isShow,
} from "./item-conditions.js";
import {
  findMediaFolder,
  isDirectlyIn,
  listSubfolders,
} from "./media-folders.js";
import { toSourceFacts } from "./source-fact-columns.js";

/**
 * Reads cataloged items. Items a user removed are invisible to every read
 * here; scans and catalog removal write item rows elsewhere.
 */
export class MediaItemRepository {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #platform: PathPlatform;

  // Needs no clock or ID source because it never writes; CatalogScanWriter
  // and catalog removal own item rows. The platform is injectable so tests
  // cover Windows folder identity on any host.
  constructor(
    db: Kysely<DatabaseSchema>,
    platform: PathPlatform = currentPathPlatform(),
  ) {
    this.#db = db;
    this.#platform = platform;
  }

  /**
   * Lists one page of items grouped by root path identity, then item path
   * identity, with ID as a stable tie-breaker so offsets address the same rows
   * on repeated reads. `total` counts every match, so callers can page without
   * loading the catalog. Exclusions bind as one JSON parameter, so any number
   * of IDs stays under SQLite's parameter limit. A folder that is not in its
   * media root matches nothing, as any other unknown filter value does. A
   * breaks filter is worked out last, over only what everything else keeps, and
   * before paging, so pages and `total` count the same rows.
   */
  async list(query: MediaItemQuery): Promise<MediaItemPage> {
    const { folder: ref, breaks = [] } = query.filter ?? {};
    const folder =
      ref && (await findMediaFolder(this.#db, ref, this.#platform));
    if (folder !== undefined && folder.kind !== "found") {
      return { items: [], total: 0 };
    }
    const matching = selectCataloged(this.#db)
      .$if(query.search !== "", (builder) =>
        builder.where(matchesSearch(query.search)),
      )
      .$if((query.excludeIds?.length ?? 0) > 0, (builder) =>
        builder.where(
          "media_items.id",
          "not in",
          jsonIdList(query.excludeIds ?? []),
        ),
      )
      .where((eb) =>
        eb.and([
          ...filterConditions(eb, query.filter ?? {}),
          ...(folder === undefined ? [] : [isBelowFolder(eb, folder)]),
        ]),
      );
    if (breaks.length === 0) {
      return readPage(matching, query.limit, query.offset);
    }
    const candidates = await matching.select("media_items.id").execute();
    const kept = await filterByBreaks(
      this.#db,
      candidates.map(({ id }) => id),
      breaks,
    );
    return readPage(
      matching.where("media_items.id", "in", jsonIdList(kept)),
      query.limit,
      query.offset,
    );
  }

  /**
   * Lists one page of what is directly in a folder: its folders, then its
   * files. Every folder of the level is read for each page, because counting
   * them walks the same rows; the files fill what the folders leave of the
   * page. A folder holding no cataloged file is not found, a media root
   * included.
   */
  async listFolder(
    ref: MediaFolderRef,
    limit: number,
    offset: number,
  ): Promise<
    | { kind: "listed"; page: MediaFolderPage }
    | { kind: "root_not_found" }
    | { kind: "folder_not_found" }
  > {
    const folder = await findMediaFolder(this.#db, ref, this.#platform);
    if (folder.kind !== "found") return folder;
    const subfolders = await listSubfolders(this.#db, folder, this.#platform);
    const typedFolders =
      (await readTypedFolders(this.#db)).get(folder.mediaRootId) ?? [];
    const folders = subfolders.slice(offset, offset + limit).map((row) => ({
      ...row,
      clipType: resolveFolderClipType(row.path, typedFolders, this.#platform),
    }));
    const files = await readPage(
      selectCataloged(this.#db)
        .where((eb) => isBelowFolder(eb, folder))
        .where(isDirectlyIn(folder)),
      limit - folders.length,
      Math.max(0, offset - subfolders.length),
    );
    const total = subfolders.length + files.total;
    return total === 0
      ? { kind: "folder_not_found" }
      : { kind: "listed", page: { folders, items: files.items, total } };
  }

  /**
   * Counts each root's cataloged items by match state, for the root list,
   * and its shows, which those counts are out of. A root without items is
   * absent. The not-looked-up and failed-lookup
   * counts use the outstanding retry's own rules, so together they are zero
   * exactly when that retry would look up nothing: a never-looked-up file
   * counts only when a lookup would search for it, which only its path hints
   * decide, so those files' paths are read and checked here.
   */
  async countMatchesByRoot(): Promise<Map<string, RootMatchCounts>> {
    const neverLookedUp = await this.#db
      .selectFrom("media_items")
      .innerJoin("media_roots", "media_roots.id", "media_items.media_root_id")
      .leftJoin(
        "metadata_matches",
        "metadata_matches.media_item_id",
        "media_items.id",
      )
      .where("media_items.removed_at", "is", null)
      .where((eb) => eb.and([isRetryable(eb), isNotLookedUp(eb)]))
      .select([
        "media_items.media_root_id",
        "media_items.path",
        "media_roots.path as root_path",
      ])
      .execute();
    const notLookedUp = new Map<string, number>();
    for (const { media_root_id, path, root_path } of neverLookedUp) {
      if (!wouldSearch(root_path, path)) continue;
      notLookedUp.set(media_root_id, (notLookedUp.get(media_root_id) ?? 0) + 1);
    }
    const rows = await this.#db
      .selectFrom("media_items")
      .leftJoin(
        "metadata_matches",
        "metadata_matches.media_item_id",
        "media_items.id",
      )
      .where("media_items.removed_at", "is", null)
      .select((eb) => [
        "media_items.media_root_id",
        eb.fn.countAll<number>().as("items"),
        eb.fn.countAll<number>().filterWhere(isShow).as("shows"),
        eb.fn
          .countAll<number>()
          .filterWhere((f) => hasMatchState(f, "matched"))
          .as("matched"),
        eb.fn
          .countAll<number>()
          .filterWhere((f) => hasMatchState(f, "ambiguous"))
          .as("needsChoice"),
        eb.fn
          .countAll<number>()
          .filterWhere((f) => f.and([isRetryable(f), isFailedLookup(f)]))
          .as("failedLookups"),
      ])
      .groupBy("media_items.media_root_id")
      .execute();
    return new Map(
      rows.map(({ media_root_id, ...counts }) => [
        media_root_id,
        { ...counts, notLookedUp: notLookedUp.get(media_root_id) ?? 0 },
      ]),
    );
  }

  /**
   * Lists the decades cataloged items were released in, oldest first, each
   * with as many items as filtering by it finds. An item with no release
   * date belongs to none.
   */
  async listDecades(): Promise<CatalogDecade[]> {
    return this.#db
      .selectFrom("media_items")
      .leftJoin(
        "content_facts",
        "content_facts.media_item_id",
        "media_items.id",
      )
      .leftJoin(
        "metadata_corrections",
        "metadata_corrections.media_item_id",
        "media_items.id",
      )
      .where("media_items.removed_at", "is", null)
      .where(effectiveReleaseDecade, "is not", null)
      .select((eb) => [
        effectiveReleaseDecade.$notNull().as("decade"),
        eb.fn.countAll<number>().as("itemCount"),
      ])
      .groupBy(effectiveReleaseDecade)
      .orderBy(effectiveReleaseDecade)
      .execute();
  }

  /**
   * Loads several items in one read, keyed by ID, so a guide of hundreds of
   * entries costs one query. Unknown and removed IDs are left out; the IDs
   * bind as one JSON parameter, so any number stays under SQLite's limit.
   */
  async listByIds(ids: readonly string[]): Promise<Map<string, MediaItem>> {
    if (ids.length === 0) return new Map();
    const rows = await selectWithMetadata(this.#db)
      .selectAll("media_items")
      .select(METADATA_COLUMNS)
      .select(SOURCE_HINT_COLUMNS)
      .where("media_items.id", "in", jsonIdList([...new Set(ids)]))
      .where("media_items.removed_at", "is", null)
      .execute();
    return new Map(rows.map((row) => [row.id, toMediaItem(row)]));
  }

  /**
   * Finds every item a search keeps, by the rule `list` uses, for a list whose
   * other conditions no SQL can express.
   */
  async findIdsMatching(search: string): Promise<Set<string>> {
    const rows = await this.#db
      .selectFrom("media_items")
      .select("id")
      .where("removed_at", "is", null)
      .where(matchesSearch(search))
      .execute();
    return new Set(rows.map(({ id }) => id));
  }

  /** Loads one item; returns undefined when the ID is unknown or removed. */
  async findById(id: string): Promise<MediaItem | undefined> {
    const row = await selectWithMetadata(this.#db)
      .selectAll("media_items")
      .select(METADATA_COLUMNS)
      .select(SOURCE_HINT_COLUMNS)
      .where("media_items.id", "=", id)
      .where("media_items.removed_at", "is", null)
      .executeTakeFirst();
    return row === undefined ? undefined : toMediaItem(row);
  }
}

/**
 * Each tagged item's tag names and tag IDs as JSON arrays in the owner's
 * order, one row per item, for joining beside other per-item rows.
 */
export function itemTags(executor: Kysely<DatabaseSchema>) {
  return executor
    .selectFrom("media_item_tags")
    .innerJoin("tags", "tags.id", "media_item_tags.tag_id")
    .select([
      "media_item_tags.media_item_id",
      sql<string>`json_group_array(tags.name order by media_item_tags.position)`.as(
        "tag_names",
      ),
      sql<string>`json_group_array(tags.id order by media_item_tags.position)`.as(
        "tag_ids",
      ),
    ])
    .groupBy("media_item_tags.media_item_id");
}

/**
 * Starts an item read with its metadata and hint rows beside it, for selecting
 * `METADATA_COLUMNS` and `SOURCE_HINT_COLUMNS`. Each table, tags included,
 * holds at most one row per item, so the joins never repeat an item. Takes any
 * executor, so a read inside a transaction sees the facts that transaction
 * writes against.
 */
export function selectWithMetadata(executor: Kysely<DatabaseSchema>) {
  return executor
    .selectFrom("media_items")
    .leftJoin(
      "metadata_matches",
      "metadata_matches.media_item_id",
      "media_items.id",
    )
    .leftJoin("content_facts", "content_facts.media_item_id", "media_items.id")
    .leftJoin(
      "metadata_provider_refs",
      "metadata_provider_refs.media_item_id",
      "media_items.id",
    )
    .leftJoin(
      "metadata_corrections",
      "metadata_corrections.media_item_id",
      "media_items.id",
    )
    .leftJoin(
      "media_item_source_hints",
      "media_item_source_hints.media_item_id",
      "media_items.id",
    )
    .leftJoin(itemTags(executor).as("item_tags"), (join) =>
      join.onRef("item_tags.media_item_id", "=", "media_items.id"),
    );
}

/**
 * Returns requested IDs absent from the catalog, in request order without
 * repeats. A removed item counts as absent, so nothing can reference it
 * again. Takes the caller's executor so the check commits with the write it
 * guards. One statement, because one per chunk of 500 held the event loop for
 * 400 ms at 20,000 IDs.
 */
export async function findUnknownMediaItemIds(
  executor: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
): Promise<string[]> {
  const requested = [...new Set(mediaItemIds)];
  const rows = await executor
    .selectFrom("media_items")
    .select("id")
    .where("id", "in", jsonIdList(requested))
    .where("removed_at", "is", null)
    .execute();
  const known = new Set(rows.map(({ id }) => id));
  return requested.filter((id) => !known.has(id));
}

// Starts a listing of the catalog: every item not removed, beside its root.
function selectCataloged(executor: Kysely<DatabaseSchema>) {
  return selectWithMetadata(executor)
    .innerJoin("media_roots", "media_roots.id", "media_items.media_root_id")
    .where("media_items.removed_at", "is", null);
}

// Reads one page of a listing and its count, in the one order every listing
// keeps.
async function readPage(
  matching: ReturnType<typeof selectCataloged>,
  limit: number,
  offset: number,
): Promise<MediaItemPage> {
  const rows = await matching
    .selectAll("media_items")
    .select(METADATA_COLUMNS)
    .select(SOURCE_HINT_COLUMNS)
    .orderBy("media_roots.path_key")
    .orderBy("media_items.path_key")
    .orderBy("media_items.id")
    .limit(limit)
    .offset(offset)
    .execute();
  const { total } = await matching
    .select((eb) => eb.fn.countAll<number>().as("total"))
    .executeTakeFirstOrThrow();
  return { items: rows.map(toMediaItem), total };
}

// Matches a title or path containing the search text. Both sides fold through
// SQLite's lower(), which folds ASCII only, so the comparison stays consistent
// for non-ASCII text; instr() avoids escaping LIKE wildcards in user input.
function matchesSearch(search: string) {
  return sql<boolean>`(instr(lower(media_items.title), lower(${search})) > 0 or instr(lower(media_items.path), lower(${search})) > 0)`;
}

// Keeps SQLite's integer booleans and internal identity key out of callers.
function toMediaItem(
  row: Selectable<MediaItemTable> & MetadataColumns & JoinedSourceHints,
): MediaItem {
  return {
    id: row.id,
    mediaRootId: row.media_root_id,
    path: row.path,
    title: row.title,
    durationMs: row.duration_ms,
    hasAudio: fromNullableSqliteBoolean(row.has_audio),
    hasVideo: fromNullableSqliteBoolean(row.has_video),
    status: row.status,
    probeError: row.probe_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSeenAt: row.last_seen_at,
    lastProbedAt: row.last_probed_at,
    sourceFacts: toSourceFacts(row),
    sourceHints: toSourceHints(row),
    clipType: row.effective_clip_type,
    ownClipType: row.clip_type,
    bumperDirection: row.bumper_direction,
    metadata: effectiveMetadata(row),
  };
}
