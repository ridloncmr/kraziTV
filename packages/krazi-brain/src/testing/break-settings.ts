import type { BreakSettings } from "../breaks/contracts.js";

/** The spec's defaults, which a channel has until its owner chooses. */
export const defaultBreakSettings: BreakSettings = {
  clockAlignment: "every_couple_of_hours",
  commercialsAir: "during_and_between_shows",
  adsInShows: "light",
  adsInMovies: "light",
  movieBreaks: "throughout",
  longestBreakMinutes: 3,
};
