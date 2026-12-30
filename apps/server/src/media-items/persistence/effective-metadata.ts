import { sql } from "kysely";

import { fromNullableSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { MetadataMatchTable } from "../../database/schema/metadata-match-table.js";
import type { MetadataProviderRefTable } from "../../database/schema/metadata-provider-ref-table.js";
import type {
  ContentIdentity,
  ContentMetadata,
  CorrectableField,
} from "../contracts.js";

// How far a matched file's probed duration may drift from its match-time
// duration before it reads as a different file; probes of one file vary
// slightly, and a re-encode of the same episode needs no review.
export const FILE_CHANGE_TOLERANCE_MS = 2_000;

/**
 * One item's tag names or tag IDs as a JSON array in the owner's order, empty
 * for an untagged item. Read item by item, because joining the tags grouped
 * by item made every read, however small, group the whole catalog's first.
 */
export function itemTagList(column: "name" | "id") {
  return sql<string>`(
    select json_group_array(${sql.ref(`tags.${column}`)} order by media_item_tags.position)
    from media_item_tags
    join tags on tags.id = media_item_tags.tag_id
    where media_item_tags.media_item_id = media_items.id
  )`;
}

/**
 * The metadata columns item reads select beside each item, aliased where a
 * name clashes with an item column or another table's. Each but the tags comes
 * from a left join, so it is null when the item has no row in that table.
 */
export const METADATA_COLUMNS = [
  "metadata_matches.state as match_state",
  "metadata_matches.extra",
  "metadata_matches.lookup_error",
  "metadata_matches.lookup_error_kind",
  "metadata_matches.matched_duration_ms",
  "content_facts.title as fact_title",
  "content_facts.series_name",
  "content_facts.season_number",
  "content_facts.episode_number",
  "content_facts.last_episode_number",
  "content_facts.release_date",
  "content_facts.episode_unlisted",
  "content_facts.genres",
  "content_facts.franchise_name",
  "content_facts.description",
  "content_facts.poster_path",
  "content_facts.series_tmdb_id",
  "content_facts.franchise_tmdb_id",
  "metadata_provider_refs.fetched_at",
  "metadata_provider_refs.refresh_error",
  "metadata_provider_refs.refresh_error_kind",
  "metadata_provider_refs.expired_at",
  "metadata_corrections.title as corrected_title",
  "metadata_corrections.series_name as corrected_series_name",
  "metadata_corrections.season_number as corrected_season_number",
  "metadata_corrections.episode_number as corrected_episode_number",
  "metadata_corrections.release_date as corrected_release_date",
  itemTagList("name").as("tags"),
  itemTagList("id").as("tag_ids"),
] as const;

/** One item's `METADATA_COLUMNS` as selected. */
export interface MetadataColumns {
  match_state: MetadataMatchTable["state"] | null;
  extra: number | null;
  lookup_error: string | null;
  lookup_error_kind: MetadataMatchTable["lookup_error_kind"];
  matched_duration_ms: number | null;
  fact_title: string | null;
  series_name: string | null;
  season_number: number | null;
  episode_number: number | null;
  last_episode_number: number | null;
  release_date: string | null;
  episode_unlisted: number | null;
  genres: string | null;
  franchise_name: string | null;
  description: string | null;
  poster_path: string | null;
  series_tmdb_id: number | null;
  franchise_tmdb_id: number | null;
  fetched_at: number | null;
  refresh_error: string | null;
  refresh_error_kind: MetadataProviderRefTable["refresh_error_kind"];
  expired_at: number | null;
  corrected_title: string | null;
  corrected_series_name: string | null;
  corrected_season_number: number | null;
  corrected_episode_number: number | null;
  corrected_release_date: string | null;
  tags: string;
  tag_ids: string;
}

/**
 * Decides the metadata an item shows from its match decision, accepted
 * facts, and the owner's corrections. Every item read goes through here, so
 * the rule for which facts win lives in one place: a correction wins over
 * the provider's fact. A corrected episode is a single episode, so it also
 * ends any multi-episode range the provider reported. An extra reports
 * `extra` rather than its stored `unmatched`, since it is never looked up.
 * Takes the item's probed duration too, to tell whether its file changed
 * since it was matched.
 */
export function effectiveMetadata(
  row: MetadataColumns & { duration_ms: number | null },
): ContentMetadata {
  const corrected: [CorrectableField, unknown][] = [
    ["title", row.corrected_title],
    ["seriesName", row.corrected_series_name],
    ["seasonNumber", row.corrected_season_number],
    ["episodeNumber", row.corrected_episode_number],
    ["releaseYear", row.corrected_release_date],
  ];
  return {
    matchState:
      row.match_state === null
        ? "not_looked_up"
        : fromNullableSqliteBoolean(row.extra)
          ? "extra"
          : row.match_state,
    lookupError: row.lookup_error,
    lookupErrorKind: row.lookup_error_kind,
    fileChanged:
      row.match_state === "matched" &&
      row.duration_ms !== null &&
      row.matched_duration_ms !== null &&
      Math.abs(row.duration_ms - row.matched_duration_ms) >
        FILE_CHANGE_TOLERANCE_MS,
    title: row.corrected_title ?? row.fact_title,
    seriesName: row.corrected_series_name ?? row.series_name,
    seasonNumber: row.corrected_season_number ?? row.season_number,
    episodeNumber: row.corrected_episode_number ?? row.episode_number,
    lastEpisodeNumber: row.corrected_episode_number ?? row.last_episode_number,
    releaseDate: row.corrected_release_date ?? row.release_date,
    episodeUnlisted: fromNullableSqliteBoolean(row.episode_unlisted) === true,
    genres: row.genres === null ? [] : (JSON.parse(row.genres) as string[]),
    franchiseName: row.franchise_name,
    description: row.description,
    posterPath: row.poster_path,
    refreshedAt: row.fetched_at,
    refreshError: row.refresh_error,
    refreshErrorKind: row.refresh_error_kind,
    tmdbDataExpired: row.expired_at !== null,
    tags: JSON.parse(row.tags) as string[],
    correctedFields: corrected.flatMap(([field, value]) =>
      value === null ? [] : [field],
    ),
  };
}

/**
 * The decade an item was released in, such as 1990, or null when its release
 * date is unknown. Applies `effectiveMetadata`'s rule in SQL, so a corrected
 * year decides the decade a filter finds the item in. Reads `content_facts`
 * and `metadata_corrections` joined to the item.
 */
export const effectiveReleaseDecade = sql<
  number | null
>`(cast(substr(coalesce(metadata_corrections.release_date, content_facts.release_date), 1, 4) as integer) / 10 * 10)`;

/** Decides an item's TMDB series, as `effectiveContentIdentity` explains. */
export function effectiveSeriesTmdbId(
  row: Pick<
    MetadataColumns,
    "corrected_series_name" | "series_name" | "series_tmdb_id"
  >,
): number | null {
  return row.corrected_series_name === null ||
    row.series_name === null ||
    row.corrected_series_name === row.series_name
    ? row.series_tmdb_id
    : null;
}

/**
 * The TMDB identities an item's content belongs to, which collection
 * criteria match on. Lives beside `effectiveMetadata` so the corrections
 * rule stays in one place: an item whose series the owner corrected to
 * another name belongs to no TMDB series, since that name has no identity
 * yet and guessing one could match the wrong show. A correction naming the
 * provider's own series, as track mapping stores, keeps the identity, and so
 * does one whose provider name expired: an unknown name is missing
 * evidence, never a confirmed mismatch.
 */
export function effectiveContentIdentity(
  row: MetadataColumns,
): ContentIdentity {
  return {
    seriesTmdbId: effectiveSeriesTmdbId(row),
    franchiseTmdbId: row.franchise_tmdb_id,
    tagIds: JSON.parse(row.tag_ids) as string[],
  };
}
