import type {
  BreakSettings,
  ChannelBreakSettings,
} from "../http/contracts/break-settings.js";
import type { BrowserApi } from "./browser-api.js";

const MINUTE_MS = 60_000;

/** What a channel with nothing saved has. */
const DEFAULTS: BreakSettings = {
  clockAlignment: "every_couple_of_hours",
  commercialsAir: "during_and_between_shows",
  adsInShows: "light",
  adsInMovies: "light",
  movieBreaks: "throughout",
  longestBreakMinutes: 3,
  infomercialStartMinute: 120,
  infomercialEndMinute: 300,
  hideInfomercialTitles: false,
};

/** The server's answer for a channel whose owner chose `chosen` and left the rest. */
export function breakSettings(
  chosen: Partial<BreakSettings> = {},
): ChannelBreakSettings {
  return {
    settings: { ...DEFAULTS, ...chosen },
    adsPerHourMs: {
      light: 4 * MINUTE_MS,
      normal: 10 * MINUTE_MS,
      heavy: 16 * MINUTE_MS,
    },
  };
}

/**
 * Serves channel `one`'s break settings, the defaults but for `saved`. As the
 * server does, a write changes only the settings it names, answers them all,
 * and is refused when it names none or one that does not exist. Returns what
 * is stored, for a test to change as another browser would.
 */
export function serveBreakSettings(
  api: BrowserApi,
  saved: Partial<BreakSettings> = {},
): BreakSettings {
  const path = "/channels/one/break-settings";
  const held = { ...DEFAULTS, ...saved };
  api.handle(path, () => api.response(breakSettings(held)));
  api.handle(
    path,
    ({ body }) => {
      const names = Object.keys(body as Partial<BreakSettings>);
      if (names.length === 0 || names.some((name) => !(name in DEFAULTS))) {
        return api.response(
          { error: { code: "invalid_request", message: "Invalid request" } },
          400,
        );
      }
      Object.assign(held, body);
      return api.response(breakSettings(held));
    },
    "PATCH",
  );
  return held;
}
