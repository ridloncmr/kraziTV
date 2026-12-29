import { buildSeriesKey } from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import { fromNullableSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  effectiveSeriesTmdbId,
  type MetadataColumns,
} from "./effective-metadata.js";

/** The facts that say what one item's file holds. */
type ContentColumns = Pick<
  MetadataColumns,
  | "extra"
  | "series_tmdb_id"
  | "series_name"
  | "season_number"
  | "episode_number"
  | "last_episode_number"
  | "corrected_series_name"
  | "corrected_season_number"
  | "corrected_episode_number"
> & { movie_tmdb_id: number | null };

/**
 * Names the episode or movie an item's file holds, the same for every file of
 * it, or null when its accepted facts do not say. An episode is told by its
 * series as episode order groups it, its season, and its number, corrections
 * winning. A multi-episode file is told by its last episode: only a program
 * that ended with that one has aired all of the file.
 */
export function contentKey(row: ContentColumns): string | null {
  if (fromNullableSqliteBoolean(row.extra) === true) return null;
  const series = buildSeriesKey({
    seriesTmdbId: effectiveSeriesTmdbId(row),
    seriesName: row.corrected_series_name ?? row.series_name,
  });
  const season = row.corrected_season_number ?? row.season_number;
  const episode =
    row.corrected_episode_number ??
    row.last_episode_number ??
    row.episode_number;
  if (series !== null && season !== null && episode !== null) {
    return JSON.stringify([series, season, episode]);
  }
  return row.movie_tmdb_id === null
    ? null
    : JSON.stringify(["movie", row.movie_tmdb_id]);
}

/**
 * Starts a read of the columns `contentKey` takes, by item ID. Narrower than
 * `selectWithMetadata`, since a regeneration may read a whole collection.
 */
export function selectContentColumns(executor: Kysely<DatabaseSchema>) {
  return executor
    .selectFrom("media_items")
    .leftJoin(
      "metadata_matches",
      "metadata_matches.media_item_id",
      "media_items.id",
    )
    .leftJoin("content_facts", "content_facts.media_item_id", "media_items.id")
    .leftJoin(
      "metadata_corrections",
      "metadata_corrections.media_item_id",
      "media_items.id",
    )
    .leftJoin("metadata_provider_refs as movie", (join) =>
      join
        .onRef("movie.media_item_id", "=", "media_items.id")
        .on("movie.external_kind", "=", "movie"),
    )
    .select([
      "media_items.id",
      "metadata_matches.extra",
      "content_facts.series_tmdb_id",
      "content_facts.series_name",
      "content_facts.season_number",
      "content_facts.episode_number",
      "content_facts.last_episode_number",
      "metadata_corrections.series_name as corrected_series_name",
      "metadata_corrections.season_number as corrected_season_number",
      "metadata_corrections.episode_number as corrected_episode_number",
      "movie.external_id as movie_tmdb_id",
    ]);
}
