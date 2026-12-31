import type { Kysely } from "kysely";

import { toSqliteBoolean } from "../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import type { ScheduleInputChange } from "./contracts.js";
import {
  findStartedTurn,
  markTurnEnded,
} from "./persistence/generated-blocks.js";
import { hasInfomercialWindow } from "./persistence/infomercial-inputs.js";

/** Whether startup found a new programming timezone, and which channels it regenerated. */
type TimezoneChangeResult =
  | { kind: "unchanged" }
  | { kind: "changed"; previous: string | null; channelIds: string[] };

/**
 * Lists the channels whose programming reads local time, in ID order: those with
 * a rule, those with anything in a bucket a break airs from, because a clip's
 * hours and the half hour are both local, and those with an infomercial window
 * or, after `now`, a night one planned. What a break's bucket holds need not be
 * able to air now, since it may again later. A planned night counts for the same
 * reason: its files may only be missing while the server restarts.
 */
async function findChannelsReadingLocalTime(
  trx: Kysely<DatabaseSchema>,
  now: number,
): Promise<{ channelId: string; hasRules: boolean }[]> {
  const rows = await trx
    .selectFrom("channels")
    .select("channels.id")
    .select((eb) =>
      eb
        .exists(
          eb
            .selectFrom("programming_rules")
            .select("programming_rules.id")
            .whereRef("programming_rules.channel_id", "=", "channels.id"),
        )
        .as("has_rules"),
    )
    .select((eb) =>
      eb
        .exists(
          eb
            .selectFrom("channel_bucket_members as member")
            .select("member.channel_id")
            .whereRef("member.channel_id", "=", "channels.id")
            .where("member.bucket", "!=", "infomercial"),
        )
        .as("has_clips"),
    )
    .select((eb) =>
      eb
        .exists(
          eb
            .selectFrom("schedule_entries as entry")
            .innerJoin(
              "programming_blocks as block",
              "block.id",
              "entry.programming_block_id",
            )
            .select("entry.id")
            .whereRef("entry.channel_id", "=", "channels.id")
            .where("entry.starts_at", ">", now)
            .where("block.infomercial_window", "=", toSqliteBoolean(true)),
        )
        .as("has_planned_night"),
    )
    .orderBy("channels.id")
    .execute();
  const channels: { channelId: string; hasRules: boolean }[] = [];
  for (const { id, has_rules, has_clips, has_planned_night } of rows) {
    const hasRules = Boolean(has_rules);
    // The window is asked about last, because that reads the bucket's files.
    if (
      hasRules ||
      has_clips ||
      has_planned_night ||
      (await hasInfomercialWindow(trx, id))
    ) {
      channels.push({ channelId: id, hasRules });
    }
  }
  return channels;
}

/**
 * Records the programming timezone directly when no channel's programming reads
 * it, so a change that can regenerate nothing never runs a schedule change, and
 * reports whether one is needed: the timezone differs from the recorded one and
 * some channel's programming reads local time.
 */
export async function recordTimezoneUnlessNeeded(
  trx: Kysely<DatabaseSchema>,
  timeZone: string,
  now: number,
): Promise<boolean> {
  const { programming_timezone: previous } = await trx
    .selectFrom("server_settings")
    .select("programming_timezone")
    .executeTakeFirstOrThrow();
  if (previous === timeZone) return false;
  if ((await findChannelsReadingLocalTime(trx, now)).length > 0) return true;
  await trx
    .updateTable("server_settings")
    .set({ programming_timezone: timeZone })
    .execute();
  return false;
}

/**
 * The programming timezone as a schedule input change (programming spec
 * 0005), applied once at startup: when it differs from the one schedules
 * were last generated in, every channel whose programming reads local time
 * regenerates after the airing program, and the new timezone is recorded in the
 * same transaction, so a later restart under it changes nothing. A channel with
 * a rule ends its started turn too, because its rules may no longer choose it;
 * clips and the half hour never chose a program, and the infomercial window ends
 * a turn itself when it opens, so a channel with no rule goes on with its turn.
 * Other channels are not touched, and covered entries are never re-evaluated
 * outside regeneration.
 */
export function programmingTimezoneChange(
  timeZone: string,
): ScheduleInputChange<TimezoneChangeResult> {
  return async (trx, now) => {
    const { programming_timezone: previous } = await trx
      .selectFrom("server_settings")
      .select("programming_timezone")
      .executeTakeFirstOrThrow();
    if (previous === timeZone) {
      return { value: { kind: "unchanged" }, affectedChannelIds: [] };
    }
    const channels = await findChannelsReadingLocalTime(trx, now);
    for (const { channelId, hasRules } of channels) {
      const started = hasRules
        ? await findStartedTurn(trx, channelId, now)
        : undefined;
      if (started !== undefined) await markTurnEnded(trx, started.block.id);
    }
    await trx
      .updateTable("server_settings")
      .set({ programming_timezone: timeZone })
      .execute();
    const channelIds = channels.map(({ channelId }) => channelId);
    return {
      value: { kind: "changed", previous, channelIds },
      affectedChannelIds: channelIds,
    };
  };
}
