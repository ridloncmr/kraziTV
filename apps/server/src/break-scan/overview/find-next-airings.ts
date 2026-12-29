import type { Kysely } from "kysely";

import { toSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { NextAiring } from "./contracts.js";

/**
 * Reads when and where each scheduled item next starts, on a channel that is on.
 * One of the channels given wins over any other, because files are checked in
 * the order those channels air them, and a list in that order has to show the
 * times it goes by.
 */
export async function findNextAirings(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
  now: number,
): Promise<Map<string, NextAiring>> {
  const rows = await db
    .selectFrom("schedule_entries as entries")
    .innerJoin("channels", "channels.id", "entries.channel_id")
    .select([
      "entries.media_item_id",
      "entries.starts_at",
      "channels.id",
      "channels.number",
      "channels.name",
    ])
    .where("channels.enabled", "=", toSqliteBoolean(true))
    .where("entries.starts_at", ">", now)
    .orderBy("entries.starts_at")
    .orderBy("channels.id")
    .execute();
  const preferred = new Set(channelIds);
  const airings = new Map<string, NextAiring>();
  for (const { media_item_id, starts_at, ...channel } of rows) {
    const known = airings.get(media_item_id);
    const isBetter =
      known === undefined ||
      (preferred.has(channel.id) && !preferred.has(known.channel.id));
    if (isBetter) airings.set(media_item_id, { startsAt: starts_at, channel });
  }
  return airings;
}
