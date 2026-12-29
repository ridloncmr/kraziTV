import type { BreakSettings } from "./contracts.js";

/** The spec's defaults, which a channel has until its owner chooses. */
export const DEFAULT_BREAK_SETTINGS: BreakSettings = {
  clockAlignment: "every_couple_of_hours",
  commercialsAir: "during_and_between_shows",
  adsInShows: "light",
  adsInMovies: "light",
  movieBreaks: "throughout",
  longestBreakMinutes: 3,
};
