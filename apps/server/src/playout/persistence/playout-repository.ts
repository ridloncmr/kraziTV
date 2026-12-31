import {
  assertFollowingCount,
  type PlayoutEntry,
  type Reservation,
} from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { readEntryBreaks } from "../../schedules/persistence/entry-breaks.js";
import { readPlayoutMedia } from "./playout-media.js";

// Every query takes the caller's executor, so the snapshot read and the
// transition coordinator's immediate transaction run the same SQL. An entry's
// breaks and media are read by further queries, so a caller must hold a
// transaction for them to belong together.

type Executor = Kysely<DatabaseSchema>;

/**
 * Finds a program cursor's entry on its channel, where following selection
 * reads from. Undefined means the cursor is stale.
 */
export async function findPlayoutEntryById(
  trx: Executor,
  channelId: string,
  entryId: string,
): Promise<PlayoutEntry | undefined> {
  const row = await selectPlayoutEntries(trx, channelId)
    .where("schedule_entries.id", "=", entryId)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  const [entry] = await toPlayoutEntries(trx, [row]);
  return entry;
}

/**
 * Lists entries overlapping `[start, end)` in sequence order. An entry that
 * only touches an edge does not overlap.
 */
export async function listPlayoutEntriesInWindow(
  trx: Executor,
  channelId: string,
  start: number,
  end: number,
): Promise<PlayoutEntry[]> {
  const rows = await selectPlayoutEntries(trx, channelId)
    .where("schedule_entries.starts_at", "<", end)
    .where("schedule_entries.ends_at", ">", start)
    .orderBy("schedule_entries.sequence_number")
    .execute();
  return toPlayoutEntries(trx, rows);
}

/**
 * Lists, in start order, the entry starting at or before `at` (the one
 * covering it, or else the last before it) and up to `after` entries
 * starting after it: what planned off-air time at or after `at` is derived from
 * (ADR 0024), however far the next entry is. A write replacing a
 * reservation leaves out that reservation's entries with
 * `excludeReservationId`, as if it were already gone.
 */
export async function listPlayoutEntriesAround(
  trx: Executor,
  channelId: string,
  at: number,
  after: number,
  excludeReservationId?: string,
): Promise<PlayoutEntry[]> {
  // SQLite reads a negative LIMIT as no limit, so a bad count fails here.
  assertFollowingCount(after);
  const latest = await selectPlayoutEntries(
    trx,
    channelId,
    excludeReservationId,
  )
    .where("schedule_entries.starts_at", "<=", at)
    .orderBy("schedule_entries.starts_at", "desc")
    .limit(1)
    .execute();
  const later = await selectPlayoutEntries(trx, channelId, excludeReservationId)
    .where("schedule_entries.starts_at", ">", at)
    .orderBy("schedule_entries.starts_at")
    .limit(after)
    .execute();
  return toPlayoutEntries(trx, [...latest, ...later]);
}

/** Whether the channel's schedule holds at least `count` entries starting after `at`. */
export async function hasEntriesAfter(
  trx: Executor,
  channelId: string,
  at: number,
  count: number,
): Promise<boolean> {
  const row = await trx
    .selectFrom("schedule_entries")
    .select("id")
    .where("channel_id", "=", channelId)
    .where("starts_at", ">", at)
    .orderBy("starts_at")
    .limit(1)
    .offset(count - 1)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Lists the ranges of the channel's reservations ending after `after`, the
 * only ones that can explain off-air time or cut an entry from then on, leaving
 * out `excludeReservationId` when a write is replacing it.
 */
export async function listReservedTimeRanges(
  trx: Executor,
  channelId: string,
  after: number,
  excludeReservationId?: string,
): Promise<Pick<Reservation, "startsAt" | "endsAt">[]> {
  const rows = await trx
    .selectFrom("reservations")
    .select(["starts_at", "ends_at"])
    .where("channel_id", "=", channelId)
    .where("ends_at", ">", after)
    .$if(excludeReservationId !== undefined, (query) =>
      query.where("id", "!=", excludeReservationId ?? ""),
    )
    .orderBy("starts_at")
    .execute();
  return rows.map((row) => ({ startsAt: row.starts_at, endsAt: row.ends_at }));
}

/**
 * Finds the earliest start in `[from, to]` of a reservation the owner let
 * interrupt (ADR 0015), leaving out `excludeReservationId` when a write is
 * replacing it: where it cuts the item airing then, and the only reason the
 * end of planned off-air time airing then may move.
 */
export async function findInterruptionStart(
  trx: Executor,
  channelId: string,
  from: number,
  to: number,
  excludeReservationId?: string,
): Promise<number | undefined> {
  const row = await trx
    .selectFrom("reservations")
    .select("starts_at")
    .where("channel_id", "=", channelId)
    .where("interrupts", "=", 1)
    .where("starts_at", ">=", from)
    .where("starts_at", "<=", to)
    .$if(excludeReservationId !== undefined, (query) =>
      query.where("id", "!=", excludeReservationId ?? ""),
    )
    .orderBy("starts_at")
    .executeTakeFirst();
  return row?.starts_at;
}

// The channel's entries with the columns a playout entry carries, without the
// entries of `excludeReservationId`'s blocks when one is given.
function selectPlayoutEntries(
  trx: Executor,
  channelId: string,
  excludeReservationId?: string,
) {
  return trx
    .selectFrom("schedule_entries")
    .select([
      "schedule_entries.id",
      "schedule_entries.media_item_id",
      "schedule_entries.title",
      "schedule_entries.starts_at",
      "schedule_entries.ends_at",
      "schedule_entries.duration_ms",
      "schedule_entries.sequence_number",
      "schedule_entries.created_at",
      "schedule_entries.updated_at",
    ])
    .where("schedule_entries.channel_id", "=", channelId)
    .$if(excludeReservationId !== undefined, (query) =>
      query.where((eb) =>
        eb.or([
          eb("schedule_entries.programming_block_id", "is", null),
          eb(
            "schedule_entries.programming_block_id",
            "not in",
            eb
              .selectFrom("programming_blocks")
              .select("id")
              .where("reservation_id", "=", excludeReservationId ?? ""),
          ),
        ]),
      ),
    );
}

type PlayoutRow = Awaited<
  ReturnType<ReturnType<typeof selectPlayoutEntries>["executeTakeFirstOrThrow"]>
>;

/**
 * Adds each entry's stored breaks and the media its program and clips air, and
 * keeps the row shapes inside this module.
 *
 * An ended entry may have lost some of that to a purge: a clip its file, which
 * leaves the clip's place and length, or every break, when its removed program
 * still airs in another entry.
 */
async function toPlayoutEntries(
  trx: Executor,
  rows: readonly PlayoutRow[],
): Promise<PlayoutEntry[]> {
  const stored = await readEntryBreaks(
    trx,
    rows.map(({ id }) => id),
  );
  const clipItemIds = [...stored.values()]
    .flat()
    .flatMap(({ clips }) => clips.flatMap((clip) => clip.mediaItemId ?? []));
  const media = await readPlayoutMedia(trx, [
    ...rows.map((row) => row.media_item_id),
    ...clipItemIds,
  ]);
  return rows.map((row) => ({
    id: row.id,
    mediaItemId: row.media_item_id,
    title: row.title,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    durationMs: row.duration_ms,
    breaks: (stored.get(row.id) ?? []).map(({ offsetMs, clips }) => ({
      offsetMs,
      clips: clips.map(({ mediaItemId, ...clip }) =>
        mediaItemId === null
          ? { ...clip, mediaItemId, promo: null }
          : { ...clip, mediaItemId, ...storedMedia(media, mediaItemId) },
      ),
    })),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    media: storedMedia(media, row.media_item_id).media,
  }));
}

/**
 * The media read for an ID an entry or clip names. Its foreign key and the
 * shared snapshot keep the row there, so a missing one is a defect.
 */
function storedMedia<Media>(
  media: ReadonlyMap<string, Media>,
  mediaItemId: string,
): Media {
  const found = media.get(mediaItemId);
  if (found === undefined) {
    throw new Error(`media item ${mediaItemId} of an entry was not read`);
  }
  return found;
}
