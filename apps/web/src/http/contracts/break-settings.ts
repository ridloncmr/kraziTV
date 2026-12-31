// Wire shapes of a channel's break settings under `/channels/:id/break-settings`.

/** How much ad time the owner asked for. */
export type AdAmount = "light" | "normal" | "heavy";

/** When a channel airs infomercials, and how the guide lists them. */
export interface InfomercialSettings {
  /** **From**, in local minutes after midnight. */
  infomercialStartMinute: number;
  /** **To**, never the same as **From**; an earlier one is past midnight. */
  infomercialEndMinute: number;
  hideInfomercialTitles: boolean;
}

/** Every setting; a `PATCH` sends only those that change. */
export interface BreakSettings extends InfomercialSettings {
  clockAlignment: "every_couple_of_hours" | "every_show" | "never";
  commercialsAir: "during_and_between_shows" | "between_shows_only";
  /** Kept while the clock decides it, so it is back once the clock is on `never`. */
  adsInShows: AdAmount;
  adsInMovies: AdAmount;
  movieBreaks: "throughout" | "before_and_after_only";
  /** Whole minutes, 1 to 10. */
  longestBreakMinutes: number;
}

/** What both the `GET` and the `PATCH` answer: every setting, and what the amounts mean. */
export interface ChannelBreakSettings {
  settings: BreakSettings;
  /** Ad milliseconds per hour of program. */
  adsPerHourMs: Record<AdAmount, number>;
}
