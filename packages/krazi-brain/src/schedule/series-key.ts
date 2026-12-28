import type { ScheduleMedia } from "./contracts.js";

/**
 * Names the series a media item belongs to, or null for a movie or an episode
 * matched to none. A bumper made for one series is chosen by this key, so the
 * key given to a program and to its series' bumpers must both come from here.
 */
export function seriesKey({
  seriesTmdbId,
}: Pick<ScheduleMedia, "seriesTmdbId">): string | null {
  return seriesTmdbId === null ? null : `tmdb:${seriesTmdbId}`;
}
