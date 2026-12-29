import {
  DEFAULT_BREAK_SETTINGS,
  type BreakSettings,
} from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { findChannelEnabled } from "../schedules/persistence/schedule-repository.js";

type SaveBreakSettingsResult =
  | { kind: "saved" | "unchanged"; settings: BreakSettings }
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
  read(channelId: string): Promise<BreakSettings> {
    return readBreakSettings(this.#db, channelId);
  }

  /**
   * Changes only the settings named, so a form that is out of date never
   * undoes a choice made in another browser. A change to what already holds
   * writes nothing and reports `unchanged`, so callers can skip regeneration.
   */
  async change(
    trx: Kysely<DatabaseSchema>,
    channelId: string,
    changes: Partial<BreakSettings>,
    now: number,
  ): Promise<SaveBreakSettingsResult> {
    if ((await findChannelEnabled(trx, channelId)) === undefined) {
      return { kind: "channel_not_found" };
    }
    const current = await readBreakSettings(trx, channelId);
    const settings = { ...current, ...changes };
    const columns = toColumns(settings);
    if (JSON.stringify(columns) === JSON.stringify(toColumns(current))) {
      return { kind: "unchanged", settings };
    }
    const stored = { ...columns, updated_at: now };
    await trx
      .insertInto("channel_break_settings")
      .values({ channel_id: channelId, ...stored, created_at: now })
      .onConflict((conflict) =>
        conflict.column("channel_id").doUpdateSet(stored),
      )
      .execute();
    return { kind: "saved", settings };
  }
}

/** Reads a channel's settings, or the defaults when it has saved none. */
async function readBreakSettings(
  db: Kysely<DatabaseSchema>,
  channelId: string,
): Promise<BreakSettings> {
  const row = await db
    .selectFrom("channel_break_settings")
    .selectAll()
    .where("channel_id", "=", channelId)
    .executeTakeFirst();
  if (row === undefined) return DEFAULT_BREAK_SETTINGS;
  return {
    clockAlignment: row.clock_alignment,
    commercialsAir: row.commercials_air,
    adsInShows: row.ads_in_shows,
    adsInMovies: row.ads_in_movies,
    movieBreaks: row.movie_breaks,
    longestBreakMinutes: row.longest_break_minutes,
  };
}

/** Names the settings as the table does, always in one order so two compare. */
function toColumns(settings: BreakSettings) {
  return {
    clock_alignment: settings.clockAlignment,
    commercials_air: settings.commercialsAir,
    ads_in_shows: settings.adsInShows,
    ads_in_movies: settings.adsInMovies,
    movie_breaks: settings.movieBreaks,
    longest_break_minutes: settings.longestBreakMinutes,
  };
}
