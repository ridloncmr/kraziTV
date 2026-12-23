import {
  DEFAULT_BROADCAST_PROFILE,
  type BroadcastProfile,
} from "@krazitv/signal";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import type { RecordSources } from "../database/writes/record-sources.js";

/**
 * Reads a channel's profile, or the defaults when it has saved none. Takes
 * the handle so a playout read can include it in its own snapshot.
 */
export async function readBroadcastProfile(
  db: Kysely<DatabaseSchema>,
  channelId: string,
): Promise<BroadcastProfile> {
  const row = await db
    .selectFrom("channel_broadcast_profiles")
    .selectAll()
    .where("channel_id", "=", channelId)
    .executeTakeFirst();
  if (row === undefined) return DEFAULT_BROADCAST_PROFILE;
  return {
    sizeMode: row.size_mode,
    ceiling: row.ceiling,
    quality: row.quality,
    effort: row.effort,
    deinterlace: row.deinterlace,
    narrowAspect: row.narrow_aspect,
    sound: row.sound,
  };
}

/**
 * Persists each channel's broadcast profile. A profile is not programming, so
 * a save never touches the schedule or any of the channel's revisions.
 */
export class BroadcastProfileRepository {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #now: () => number;

  // The clock is injectable so tests can assert exact timestamps.
  constructor(
    db: Kysely<DatabaseSchema>,
    options: Pick<RecordSources, "now"> = {},
  ) {
    this.#db = db;
    this.#now = options.now ?? Date.now;
  }

  /** Reads outside any snapshot, for the owner's settings form. */
  read(channelId: string): Promise<BroadcastProfile> {
    return readBroadcastProfile(this.#db, channelId);
  }

  /**
   * Replaces a channel's profile and returns whether the channel exists. The
   * check shares the write's transaction, so a channel deleted meanwhile is
   * reported instead of failing its foreign key.
   */
  save(channelId: string, profile: BroadcastProfile): Promise<boolean> {
    return runImmediateTransaction(this.#db, async (trx) => {
      const channel = await trx
        .selectFrom("channels")
        .select("id")
        .where("id", "=", channelId)
        .executeTakeFirst();
      if (channel === undefined) return false;
      const now = this.#now();
      const columns = {
        size_mode: profile.sizeMode,
        ceiling: profile.ceiling,
        quality: profile.quality,
        effort: profile.effort,
        deinterlace: profile.deinterlace,
        narrow_aspect: profile.narrowAspect,
        sound: profile.sound,
        updated_at: now,
      };
      await trx
        .insertInto("channel_broadcast_profiles")
        .values({ channel_id: channelId, ...columns, created_at: now })
        .onConflict((conflict) =>
          conflict.column("channel_id").doUpdateSet(columns),
        )
        .execute();
      return true;
    });
  }
}
