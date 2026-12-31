import { findCalendarProblem } from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import {
  fromSqliteBoolean,
  toSqliteBoolean,
} from "../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { findChannelEnabled } from "../schedules/persistence/schedule-repository.js";
import {
  DEFAULT_CHANNEL_BREAK_SETTINGS,
  type ChannelBreakSettings,
} from "./contracts.js";

type SaveBreakSettingsResult =
  | {
      /** `titles_saved` changed only how the guide words infomercials. */
      kind: "saved" | "titles_saved" | "unchanged";
      settings: ChannelBreakSettings;
    }
  /** The window the change would leave is not one, and why. */
  | { kind: "invalid_window"; message: string }
  | { kind: "channel_not_found" };

/**
 * Persists each channel's break settings. The write takes the caller's pinned
 * executor and effective time because it runs only inside a schedule input
 * change, whose regeneration commits in the same immediate transaction.
 */
export class BreakSettingsRepository {
  readonly #db: Kysely<DatabaseSchema>;

  // Reads take this handle; a write is given the transaction it belongs to.
  constructor(db: Kysely<DatabaseSchema>) {
    this.#db = db;
  }

  /** Reads outside any snapshot, for the owner's settings form. */
  read(channelId: string): Promise<ChannelBreakSettings> {
    return readBreakSettings(this.#db, channelId);
  }

  /**
   * Changes only the settings named, so a form that is out of date never
   * undoes a choice made in another browser. A change to what already holds
   * writes nothing and reports `unchanged`, and hiding titles alone reports
   * `titles_saved`, so callers can skip regeneration for both. The window is
   * checked as the change would leave it, since a change may name one end only.
   */
  async change(
    trx: Kysely<DatabaseSchema>,
    channelId: string,
    changes: Partial<ChannelBreakSettings>,
    now: number,
  ): Promise<SaveBreakSettingsResult> {
    if ((await findChannelEnabled(trx, channelId)) === undefined) {
      return { kind: "channel_not_found" };
    }
    const current = await readBreakSettings(trx, channelId);
    const settings = { ...current, ...changes };
    const problem = findCalendarProblem({
      dates: { kind: "any" },
      weekdays: null,
      window: toInfomercialWindow(settings),
    });
    if (problem !== null) {
      return { kind: "invalid_window", message: problem.message };
    }
    const columns = toColumns(settings);
    const isSameAs = (other: ChannelBreakSettings) =>
      JSON.stringify(columns) === JSON.stringify(toColumns(other));
    if (isSameAs(current)) return { kind: "unchanged", settings };
    const { hideInfomercialTitles } = settings;
    const stored = { ...columns, updated_at: now };
    await trx
      .insertInto("channel_break_settings")
      .values({ channel_id: channelId, ...stored, created_at: now })
      .onConflict((conflict) =>
        conflict.column("channel_id").doUpdateSet(stored),
      )
      .execute();
    return {
      kind: isSameAs({ ...current, hideInfomercialTitles })
        ? "titles_saved"
        : "saved",
      settings,
    };
  }
}

/** Gives **From** and **To** as the window kraziBrain takes. */
export function toInfomercialWindow({
  infomercialStartMinute: startMinute,
  infomercialEndMinute: endMinute,
}: ChannelBreakSettings) {
  return { startMinute, endMinute };
}

/**
 * Reads a channel's settings, or the defaults when it has saved none, through
 * the caller's executor so they belong to whatever else it reads.
 */
export async function readBreakSettings(
  db: Kysely<DatabaseSchema>,
  channelId: string,
): Promise<ChannelBreakSettings> {
  const row = await db
    .selectFrom("channel_break_settings")
    .selectAll()
    .where("channel_id", "=", channelId)
    .executeTakeFirst();
  if (row === undefined) return DEFAULT_CHANNEL_BREAK_SETTINGS;
  return {
    clockAlignment: row.clock_alignment,
    commercialsAir: row.commercials_air,
    adsInShows: row.ads_in_shows,
    adsInMovies: row.ads_in_movies,
    movieBreaks: row.movie_breaks,
    longestBreakMinutes: row.longest_break_minutes,
    infomercialStartMinute: row.infomercial_start_minute,
    infomercialEndMinute: row.infomercial_end_minute,
    hideInfomercialTitles: fromSqliteBoolean(row.hide_infomercial_titles),
  };
}

/** Names the settings as the table does, always in one order so two compare. */
function toColumns(settings: ChannelBreakSettings) {
  return {
    clock_alignment: settings.clockAlignment,
    commercials_air: settings.commercialsAir,
    ads_in_shows: settings.adsInShows,
    ads_in_movies: settings.adsInMovies,
    movie_breaks: settings.movieBreaks,
    longest_break_minutes: settings.longestBreakMinutes,
    infomercial_start_minute: settings.infomercialStartMinute,
    infomercial_end_minute: settings.infomercialEndMinute,
    hide_infomercial_titles: toSqliteBoolean(settings.hideInfomercialTitles),
  };
}
