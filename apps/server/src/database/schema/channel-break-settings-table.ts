import type { BreakSettings } from "@krazitv/krazi-brain";

import type { SqliteBoolean } from "../columns/sqlite-boolean.js";

/**
 * A channel's break settings; a channel without a row has the defaults. Kept
 * apart from `channel_programming_settings`, whose row every configuration
 * write creates.
 */
export interface ChannelBreakSettingsTable {
  channel_id: string;
  clock_alignment: BreakSettings["clockAlignment"];
  commercials_air: BreakSettings["commercialsAir"];
  ads_in_shows: BreakSettings["adsInShows"];
  ads_in_movies: BreakSettings["adsInMovies"];
  movie_breaks: BreakSettings["movieBreaks"];
  longest_break_minutes: number;
  /** Minutes after local midnight, 0 to 1439; the two are never equal. */
  infomercial_start_minute: number;
  infomercial_end_minute: number;
  hide_infomercial_titles: SqliteBoolean;
  created_at: number;
  updated_at: number;
}
