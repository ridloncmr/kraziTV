import {
  sql,
  type Expression,
  type ExpressionBuilder,
  type SqlBool,
} from "kysely";

import { correctsAnyFact } from "../../content-metadata/persistence/corrected-columns.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type {
  CatalogFilter,
  ContentTypeFilter,
  MatchStateFilter,
  MediaDetailFilter,
  PictureSizeFilter,
  ShapeFilter,
} from "../contracts.js";
import {
  effectiveReleaseDecade,
  FILE_CHANGE_TOLERANCE_MS,
} from "./effective-metadata.js";

/**
 * True for a show: an item that is neither a clip nor an infomercial, which are
 * never looked up on TMDB, counted as waiting for it, or offered for review.
 * Every read that leaves them out shares this rule.
 */
export function isShow(eb: ExpressionBuilder<DatabaseSchema, "media_items">) {
  return eb("media_items.effective_clip_type", "=", "show");
}

/**
 * True for an item never looked up: it has no decision row. Reads
 * `metadata_matches` left-joined to the item, so the match-state filter,
 * the outstanding lookup retry, and each root's count share one rule.
 */
export function isNotLookedUp(
  eb: ExpressionBuilder<DatabaseSchema, "metadata_matches">,
) {
  return eb("metadata_matches.state", "is", null);
}

/**
 * True for an item whose last lookup failed: unmatched with a lookup error,
 * never an extra. Reads `metadata_matches` joined to the item, so the
 * outstanding lookup retry and each root's count share one rule.
 */
export function isFailedLookup(
  eb: ExpressionBuilder<DatabaseSchema, "metadata_matches">,
) {
  return eb.and([
    eb("metadata_matches.state", "=", "unmatched"),
    eb("metadata_matches.extra", "=", 0),
    eb("metadata_matches.lookup_error", "is not", null),
  ]);
}

/**
 * True for an item a lookup retry may look up: an available show with a probed
 * duration, and never an extra. Reads `metadata_matches` left-joined, so an
 * item never looked up qualifies.
 */
export function isRetryable(
  eb: ExpressionBuilder<DatabaseSchema, "media_items" | "metadata_matches">,
) {
  return eb.and([
    isShow(eb),
    eb("media_items.status", "=", "available"),
    eb("media_items.duration_ms", "is not", null),
    isNotExtra(eb),
  ]);
}

// True for an item that is not an extra, including one with no decision row.
function isNotExtra(eb: ExpressionBuilder<DatabaseSchema, "metadata_matches">) {
  return eb.or([
    eb("metadata_matches.extra", "is", null),
    eb("metadata_matches.extra", "=", 0),
  ]);
}

/**
 * Whether an item's effective match state is `state`. Only a show has one: a
 * clip may keep the match it had as a show, but it waits for nothing and asks
 * the owner nothing.
 */
export function hasMatchState(
  eb: ExpressionBuilder<
    DatabaseSchema,
    "media_items" | "metadata_matches" | "content_facts"
  >,
  state: MatchStateFilter,
): Expression<SqlBool> {
  return eb.and([isShow(eb), hasDecision(eb, state)]);
}

// Whether an item's match decision reads as `state`, decided as
// effectiveMetadata and the Media Library label decide it: no decision row
// means never looked up, an extra has no match state, a lookup error tells a
// failed lookup from one TMDB answered without a match, and a matched file
// whose duration moved past the tolerance has changed.
function hasDecision(
  eb: ExpressionBuilder<
    DatabaseSchema,
    "media_items" | "metadata_matches" | "content_facts"
  >,
  state: MatchStateFilter,
): Expression<SqlBool> {
  switch (state) {
    case "not_looked_up":
      return isNotLookedUp(eb);
    case "file_changed":
      return eb.and([
        eb("metadata_matches.state", "=", "matched"),
        sql<SqlBool>`abs(${eb.ref("media_items.duration_ms")} - ${eb.ref("metadata_matches.matched_duration_ms")}) > ${FILE_CHANGE_TOLERANCE_MS}`,
      ]);
    case "episode_unlisted":
      return eb("content_facts.episode_unlisted", "=", 1);
    case "lookup_failed":
      return isFailedLookup(eb);
    case "unmatched":
      return eb.and([
        eb("metadata_matches.state", "=", "unmatched"),
        eb("metadata_matches.extra", "=", 0),
        eb("metadata_matches.lookup_error", "is", null),
      ]);
    default:
      return eb.and([
        eb("metadata_matches.state", "=", state),
        eb("metadata_matches.extra", "=", 0),
      ]);
  }
}

// Whether an item is of type `type`. An extra carries no accepted facts, but
// it is checked first so a type never depends on that.
function hasContentType(
  eb: ExpressionBuilder<DatabaseSchema, "metadata_matches" | "content_facts">,
  type: ContentTypeFilter,
): Expression<SqlBool> {
  if (type === "extra") return eb("metadata_matches.extra", "=", 1);
  const known =
    type === "unidentified"
      ? eb.or([
          eb("content_facts.content_type", "is", null),
          eb("content_facts.content_type", "=", "unknown"),
        ])
      : eb("content_facts.content_type", "=", type);
  return eb.and([isNotExtra(eb), known]);
}

// Whether `detail` is true of an item. A correction counts only when
// it corrects a fact, as it does for settling scans; tags alone do not.
function hasDetail(
  eb: ExpressionBuilder<
    DatabaseSchema,
    "media_items" | "metadata_provider_refs"
  >,
  detail: MediaDetailFilter,
): Expression<SqlBool> {
  switch (detail) {
    case "corrected":
      return eb.exists(
        eb
          .selectFrom("metadata_corrections")
          .select("metadata_corrections.media_item_id")
          .whereRef("metadata_corrections.media_item_id", "=", "media_items.id")
          .where(correctsAnyFact),
      );
    case "tmdb_expired":
      return eb("metadata_provider_refs.expired_at", "is not", null);
    case "refresh_failed":
      return eb("metadata_provider_refs.refresh_error", "is not", null);
    case "needs_rescan":
      return eb("media_items.source_facts_version", "is", null);
    case "hinted":
      return eb.exists(
        eb
          .selectFrom("media_item_source_hints")
          .select("media_item_source_hints.media_item_id")
          .whereRef(
            "media_item_source_hints.media_item_id",
            "=",
            "media_items.id",
          ),
      );
  }
}

// The frame heights each picture size covers, the upper one excluded.
const PICTURE_HEIGHTS: Record<
  PictureSizeFilter,
  { from: number; below: number }
> = {
  "4k": { from: 2160, below: Infinity },
  "1080p": { from: 1080, below: 2160 },
  "720p": { from: 720, below: 1080 },
  sd: { from: 0, below: 720 },
};

// Whether an item's frame height falls in `size`. An unknown height compares
// as null, so it falls in none.
function hasPictureSize(
  eb: ExpressionBuilder<DatabaseSchema, "media_items">,
  size: PictureSizeFilter,
): Expression<SqlBool> {
  const { from, below } = PICTURE_HEIGHTS[size];
  return eb.and([
    eb("media_items.video_height", ">=", from),
    eb("media_items.video_height", "<", below),
  ]);
}

// Whether an item's display aspect is of `shape`. Widescreen starts at 1.6,
// between 4:3 and 16:9, so near-16:9 encodes and 1.66:1 films count as wide.
// Cross-multiplied integers keep the edge exact. A file that states no sample
// aspect ratio has square pixels. An unknown frame size compares as null, so it
// has neither shape.
function hasShape(shape: ShapeFilter): Expression<SqlBool> {
  const widescreen = sql<SqlBool>`media_items.video_width * coalesce(media_items.video_sar_num, 1) * 5 >= media_items.video_height * coalesce(media_items.video_sar_den, 1) * 8`;
  return shape === "widescreen"
    ? widescreen
    : sql<SqlBool>`not (${widescreen})`;
}

/**
 * True for an item at any level below a folder, given the folder's key prefix
 * from `mediaFolderKey`. A key range rather than a pattern, so SQLite reads
 * only the folder's part of the root's path-key index: the prefix ends in the
 * separator, so every key below the folder sorts before the prefix with that
 * separator raised by one.
 */
export function isBelowFolder(
  eb: ExpressionBuilder<DatabaseSchema, "media_items">,
  folder: { mediaRootId: string; keyPrefix: string },
): Expression<SqlBool> {
  const { mediaRootId, keyPrefix } = folder;
  const separator = keyPrefix.charCodeAt(keyPrefix.length - 1);
  const end = keyPrefix.slice(0, -1) + String.fromCharCode(separator + 1);
  return eb.and([
    eb("media_items.media_root_id", "=", mediaRootId),
    eb("media_items.path_key", ">=", keyPrefix),
    eb("media_items.path_key", "<", end),
  ]);
}

/**
 * One condition per non-empty filter field, each matching any of its values.
 * `folder` and `breaks` are left to the caller: finding a folder's key reads
 * its media root, and no SQL condition can say which break points are trusted.
 * Series identity follows effectiveContentIdentity: an episode whose series
 * the owner corrected to another name belongs to no TMDB series, so these
 * filters keep what the same collection criterion matches.
 */
export function filterConditions(
  eb: ExpressionBuilder<
    DatabaseSchema,
    | "media_items"
    | "metadata_matches"
    | "content_facts"
    | "metadata_corrections"
    | "metadata_provider_refs"
  >,
  filter: CatalogFilter,
): Expression<SqlBool>[] {
  const conditions: Expression<SqlBool>[] = [];
  const {
    matchStates = [],
    contentTypes = [],
    details = [],
    collections = [],
    statuses = [],
    mediaRootIds = [],
    seriesTmdbIds = [],
    franchiseTmdbIds = [],
    genres = [],
    tagIds = [],
    pictureSizes = [],
    shapes = [],
    fieldOrders = [],
    decades = [],
    clipTypes = [],
  } = filter;
  if (matchStates.length > 0) {
    conditions.push(
      eb.or(matchStates.map((state) => hasMatchState(eb, state))),
    );
  }
  if (contentTypes.length > 0) {
    conditions.push(
      eb.or(contentTypes.map((type) => hasContentType(eb, type))),
    );
  }
  if (details.length > 0) {
    conditions.push(eb.or(details.map((detail) => hasDetail(eb, detail))));
  }
  if (collections.includes("none")) {
    conditions.push(
      eb.not(
        eb.exists(
          eb
            .selectFrom("media_collection_items")
            .select("media_collection_items.media_item_id")
            .whereRef(
              "media_collection_items.media_item_id",
              "=",
              "media_items.id",
            ),
        ),
      ),
    );
  }
  if (statuses.length > 0) {
    conditions.push(eb("media_items.status", "in", statuses));
  }
  if (mediaRootIds.length > 0) {
    conditions.push(eb("media_items.media_root_id", "in", mediaRootIds));
  }
  if (seriesTmdbIds.length > 0) {
    conditions.push(
      eb.and([
        eb("content_facts.series_tmdb_id", "in", seriesTmdbIds),
        eb.or([
          eb("metadata_corrections.series_name", "is", null),
          eb("content_facts.series_name", "is", null),
          eb(
            "metadata_corrections.series_name",
            "=",
            eb.ref("content_facts.series_name"),
          ),
        ]),
      ]),
    );
  }
  if (franchiseTmdbIds.length > 0) {
    conditions.push(
      eb("content_facts.franchise_tmdb_id", "in", franchiseTmdbIds),
    );
  }
  if (genres.length > 0) {
    conditions.push(
      sql<SqlBool>`exists (select 1 from json_each(content_facts.genres) where json_each.value in (${sql.join(genres)}))`,
    );
  }
  if (tagIds.length > 0) {
    conditions.push(
      eb.exists(
        eb
          .selectFrom("media_item_tags")
          .select("media_item_tags.media_item_id")
          .whereRef("media_item_tags.media_item_id", "=", "media_items.id")
          .where("media_item_tags.tag_id", "in", tagIds),
      ),
    );
  }
  if (pictureSizes.length > 0) {
    conditions.push(
      eb.or(pictureSizes.map((size) => hasPictureSize(eb, size))),
    );
  }
  if (shapes.length > 0) conditions.push(eb.or(shapes.map(hasShape)));
  if (fieldOrders.length > 0) {
    conditions.push(eb("media_items.video_field_order", "in", fieldOrders));
  }
  if (decades.length > 0) {
    conditions.push(eb(effectiveReleaseDecade, "in", decades));
  }
  if (clipTypes.length > 0) {
    conditions.push(eb("media_items.effective_clip_type", "in", clipTypes));
  }
  return conditions;
}
