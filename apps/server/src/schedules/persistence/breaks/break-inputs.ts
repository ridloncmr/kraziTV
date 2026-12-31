import type {
  BreakInputs,
  ChannelBuckets,
  ProgrammingAssignment,
} from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import { readBreakSettings } from "../../../break-settings/break-settings-repository.js";
import {
  BUCKETS,
  type ResolvedBucket,
} from "../../../channel-buckets/contracts.js";
import { resolveBuckets } from "../../../channel-buckets/persistence/resolve-buckets.js";
import type { DatabaseSchema } from "../../../database/schema/database-schema.js";
import { jsonIdList } from "../../../database/writes/parameter-chunks.js";
import { readClipProgress, readEntryBreaks } from "./entry-breaks.js";

type Executor = Kysely<DatabaseSchema>;

/** Infomercials are programs in a window of their own, never clips in a break. */
const BREAK_BUCKETS = BUCKETS.filter((bucket) => bucket !== "infomercial");

/** The shortest file that counts as a movie when nothing says what it is. */
const UNMATCHED_MOVIE_MS = 70 * 60_000;

/**
 * Reads what a channel's breaks are planned from when it generates from
 * `startsAt`, or undefined when nothing could air in one and none ever has.
 * `keptBefore` reads the clip progress a regeneration from there would keep, as
 * `loadProgrammingInputs` does. The programs' break points are left out: they
 * are read for the programs a run chooses, which nobody knows yet.
 */
export async function loadBreakInputs(
  trx: Executor,
  channelId: string,
  assignments: readonly ProgrammingAssignment[],
  startsAt: number,
  keptBefore?: number,
): Promise<BreakInputs | undefined> {
  const buckets = toChannelBuckets(
    await resolveBuckets(trx, channelId, BREAK_BUCKETS),
  );
  const progress = await readClipProgress(trx, channelId, keptBefore);
  const isOff = Object.values(buckets).every(
    (clips: ChannelBuckets[keyof ChannelBuckets]) => clips.length === 0,
  );
  if (isOff && Object.keys(progress.shuffles).length === 0) return undefined;
  return {
    settings: await readBreakSettings(trx, channelId),
    buckets,
    progress,
    previousProgramEndsAt: await findPreviousProgramEnd(
      trx,
      channelId,
      startsAt,
    ),
    breakPoints: new Map(),
    movieIds: await findMovieIds(trx, programIds(assignments)),
  };
}

/** Names what each bucket gives the way kraziBrain does. */
function toChannelBuckets(resolved: readonly ResolvedBucket[]): ChannelBuckets {
  const clipsOf = (name: ResolvedBucket["bucket"]) =>
    resolved.find(({ bucket }) => bucket === name)?.clips ?? [];
  return {
    commercials: clipsOf("commercial"),
    filler: clipsOf("filler"),
    promos: clipsOf("promo"),
    bumpers: clipsOf("bumper"),
    stationIds: clipsOf("station_id"),
  };
}

/** Lists every file the assignments can air, each as often as they hold it. */
function programIds(assignments: readonly ProgrammingAssignment[]): string[] {
  return assignments.flatMap(({ members }) =>
    members.flatMap((member) =>
      member.kind === "collection"
        ? member.members.map(({ id }) => id)
        : [member.media.id],
    ),
  );
}

/**
 * Finds which of the files are movies: those whose content says so, and those
 * nothing was matched to that are as long as one (spec 0004).
 */
async function findMovieIds(
  trx: Executor,
  mediaItemIds: readonly string[],
): Promise<Set<string>> {
  const rows = await trx
    .selectFrom("media_items")
    .leftJoin("content_facts", "content_facts.media_item_id", "media_items.id")
    .select("media_items.id")
    .where("media_items.id", "in", jsonIdList([...new Set(mediaItemIds)]))
    .where((eb) =>
      eb.or([
        eb("content_facts.content_type", "=", "movie"),
        eb.and([
          eb("content_facts.content_type", "is", null),
          eb("media_items.duration_ms", ">=", UNMATCHED_MOVIE_MS),
        ]),
      ]),
    )
    .execute();
  return new Set(rows.map(({ id }) => id));
}

/**
 * Finds when the last program before an instant ended, without the break after
 * it, or null when there is none. One that was cut short ended at the cut.
 */
async function findPreviousProgramEnd(
  trx: Executor,
  channelId: string,
  before: number,
): Promise<number | null> {
  const entry = await trx
    .selectFrom("schedule_entries")
    .select(["id", "starts_at", "ends_at", "duration_ms"])
    .where("channel_id", "=", channelId)
    .where("starts_at", "<", before)
    .orderBy("starts_at", "desc")
    .limit(1)
    .executeTakeFirst();
  if (entry === undefined) return null;
  const breaks = (await readEntryBreaks(trx, [entry.id])).get(entry.id) ?? [];
  const insideMs = breaks
    .filter(({ offsetMs }) => offsetMs !== null)
    .flatMap(({ clips }) => clips)
    .reduce((sum, { durationMs }) => sum + durationMs, 0);
  return Math.min(
    entry.starts_at + entry.duration_ms + insideMs,
    entry.ends_at,
  );
}
