import { isDeepStrictEqual } from "node:util";

import type {
  BreakClip,
  ClipProgress,
  FilledBreak,
  GeneratedScheduleEntry,
  InfomercialProgress,
} from "@krazitv/krazi-brain";
import type { Insertable, Kysely } from "kysely";

import type { ChannelClipProgressTable } from "../../../database/schema/channel-clip-progress-table.js";
import type { DatabaseSchema } from "../../../database/schema/database-schema.js";
import type { ScheduleBreakClipTable } from "../../../database/schema/schedule-break-clip-table.js";
import type { ScheduleEntryBreakTable } from "../../../database/schema/schedule-entry-break-table.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../../database/writes/parameter-chunks.js";
import type { DeletedEntry } from "../../contracts.js";

// Every function here takes the caller's executor: an entry's breaks and the
// clip progress after them are written only inside the schedule transaction
// that writes the entry.

type Executor = Kysely<DatabaseSchema>;

type Shuffles = ClipProgress["shuffles"];

/** The cycle the infomercial window's progress is stored under, beside the clips' own. */
const INFOMERCIAL_CYCLE = "infomercial";

/**
 * One of an entry's breaks as stored. A generated clip names no media item, nor
 * does one of an ended entry whose file a purge has deleted.
 */
interface StoredBreak {
  offsetMs: FilledBreak["offsetMs"];
  clips: (Pick<BreakClip, "kind" | "durationMs"> & {
    mediaItemId: string | null;
  })[];
}

/**
 * Writes what one chunk decided about its entries' breaks: the breaks with
 * their clips, each shuffle those moved, and the infomercials' progress after
 * each one aired. `entryIds` are the IDs the entries were stored under, in the
 * same order.
 */
export async function insertEntryBreaks(
  trx: Executor,
  channelId: string,
  entries: readonly GeneratedScheduleEntry[],
  entryIds: readonly string[],
  now: number,
): Promise<void> {
  const breaks: Insertable<ScheduleEntryBreakTable>[] = [];
  const clips: Insertable<ScheduleBreakClipTable>[] = [];
  for (const [index, entry] of entries.entries()) {
    for (const [position, filled] of (entry.breaks ?? []).entries()) {
      const key = { schedule_entry_id: entryIds[index] ?? "" };
      breaks.push({ ...key, position, offset_ms: filled.offsetMs });
      for (const [clipPosition, clip] of filled.clips.entries()) {
        clips.push({
          ...key,
          break_position: position,
          position: clipPosition,
          source_kind: "media_item",
          media_item_id: chosenMediaItemId(clip),
          kind: clip.kind,
          duration_ms: clip.durationMs,
        });
      }
    }
  }
  for (const chunk of parameterChunks(breaks)) {
    await trx.insertInto("schedule_entry_breaks").values(chunk).execute();
  }
  for (const chunk of parameterChunks(clips)) {
    await trx.insertInto("schedule_break_clips").values(chunk).execute();
  }
  await insertProgress(trx, channelId, entries, now);
}

/**
 * The media item a clip airs. Refuses a promo's held spot, which nothing can
 * store yet: left out, its entry would end after its stored breaks do.
 */
function chosenMediaItemId({
  mediaItemId,
}: FilledBreak["clips"][number]): string {
  if (mediaItemId === null) {
    throw new Error("a promo's held spot cannot be stored with its break");
  }
  return mediaItemId;
}

/**
 * Stores each shuffle an entry's breaks moved and the infomercials' progress
 * after each entry that is one, and forgets the rows nothing can go back to any
 * more. A series with a bumper of its own has shuffles of its own, so storing
 * them all with every entry would cost megabytes a day.
 */
async function insertProgress(
  trx: Executor,
  channelId: string,
  entries: readonly GeneratedScheduleEntry[],
  now: number,
): Promise<void> {
  if (
    entries.every(
      ({ clipProgress, infomercialProgress }) =>
        clipProgress === undefined && infomercialProgress === undefined,
    )
  ) {
    return;
  }
  let { shuffles: before } = await readClipProgress(trx, channelId);
  const rows: Insertable<ChannelClipProgressTable>[] = [];
  for (const { clipProgress, infomercialProgress, sequenceNumber } of entries) {
    if (infomercialProgress !== undefined) {
      rows.push({
        channel_id: channelId,
        cycle_key: INFOMERCIAL_CYCLE,
        sequence_number: sequenceNumber,
        progress: JSON.stringify(infomercialProgress),
      });
    }
    const after = clipProgress?.shuffles ?? before;
    for (const cycleKey of movedShuffles(before, after)) {
      rows.push({
        channel_id: channelId,
        cycle_key: cycleKey,
        sequence_number: sequenceNumber,
        progress: JSON.stringify(after[cycleKey]),
      });
    }
    before = after;
  }
  for (const chunk of parameterChunks(rows)) {
    await trx.insertInto("channel_clip_progress").values(chunk).execute();
  }
  await deleteSupersededProgress(trx, channelId, now);
}

/** Lists the shuffles that stand elsewhere after an entry than before it. */
function movedShuffles(before: Shuffles, after: Shuffles): string[] {
  return Object.keys(after).filter(
    (key) =>
      // One that did not move is most often the same object.
      before[key] !== after[key] && !isDeepStrictEqual(before[key], after[key]),
  );
}

/**
 * Deletes each row that an entry which has ended has a newer one than. No
 * regeneration goes back past an ended entry, and a row can hold most of a
 * bucket. Entries end in the order they are numbered, so the first that has not
 * ended tells which have, purged ones included.
 */
async function deleteSupersededProgress(
  trx: Executor,
  channelId: string,
  now: number,
): Promise<void> {
  const unended = await trx
    .selectFrom("schedule_entries")
    .select((eb) => eb.fn.min("sequence_number").as("first"))
    .where("channel_id", "=", channelId)
    .where("ends_at", ">", now)
    .executeTakeFirst();
  await trx
    .deleteFrom("channel_clip_progress")
    .where("channel_id", "=", channelId)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("channel_clip_progress as newer")
          .select("newer.sequence_number")
          .where("newer.channel_id", "=", channelId)
          .whereRef("newer.cycle_key", "=", "channel_clip_progress.cycle_key")
          .whereRef(
            "newer.sequence_number",
            ">",
            "channel_clip_progress.sequence_number",
          )
          .where(
            "newer.sequence_number",
            "<",
            unended?.first ?? Number.MAX_SAFE_INTEGER,
          ),
      ),
    )
    .execute();
}

/**
 * Reads the clip progress the channel's last entry left, which generation
 * continues from: each shuffle from its newest row, and what the last break
 * aired from the entry itself. With `keptBefore`, it is as a regeneration
 * deleting every entry from there on would leave it, for a preview, which
 * deletes nothing. A channel that has aired no clip has neither, which reads
 * back as the start of both.
 */
export async function readClipProgress(
  trx: Executor,
  channelId: string,
  keptBefore = Infinity,
): Promise<ClipProgress> {
  const keptBelow = await findKeptBelow(trx, channelId, keptBefore);
  const rows = await selectNewestProgress(trx, channelId, keptBelow)
    .where("row.cycle_key", "!=", INFOMERCIAL_CYCLE)
    .execute();
  const last = await trx
    .selectFrom("schedule_entries")
    .select("last_break_media_item_ids")
    .where("channel_id", "=", channelId)
    .where("sequence_number", "<", keptBelow)
    .orderBy("sequence_number", "desc")
    .limit(1)
    .executeTakeFirst();
  return {
    lastBreakMediaItemIds: JSON.parse(
      last?.last_break_media_item_ids ?? "[]",
    ) as string[],
    shuffles: Object.fromEntries(
      rows.map((row) => [
        row.cycle_key,
        JSON.parse(row.progress) as Shuffles[string],
      ]),
    ),
  };
}

/**
 * Reads how far the channel has played through its infomercials, or null before
 * any has aired, as `readClipProgress` reads the clips' progress. The last entry
 * of all is often a show, so it is read from the last infomercial.
 */
export async function readInfomercialProgress(
  trx: Executor,
  channelId: string,
  keptBefore = Infinity,
): Promise<InfomercialProgress | null> {
  const keptBelow = await findKeptBelow(trx, channelId, keptBefore);
  const row = await selectNewestProgress(trx, channelId, keptBelow)
    .where("row.cycle_key", "=", INFOMERCIAL_CYCLE)
    .executeTakeFirst();
  return row === undefined
    ? null
    : (JSON.parse(row.progress) as InfomercialProgress);
}

/**
 * Finds the number every entry is below that a regeneration deleting from
 * `keptBefore` on would keep. Progress goes by number, as `restoreClipProgress`
 * deletes it.
 */
async function findKeptBelow(
  trx: Executor,
  channelId: string,
  keptBefore: number,
): Promise<number> {
  const deleted =
    keptBefore === Infinity
      ? undefined
      : await trx
          .selectFrom("schedule_entries")
          .select((eb) => eb.fn.min("sequence_number").as("first"))
          .where("channel_id", "=", channelId)
          .where("starts_at", ">=", keptBefore)
          .executeTakeFirst();
  return deleted?.first ?? Number.MAX_SAFE_INTEGER;
}

/** Starts a read of each cycle's newest row below a number, as `row`. */
function selectNewestProgress(
  trx: Executor,
  channelId: string,
  keptBelow: number,
) {
  return trx
    .selectFrom("channel_clip_progress as row")
    .select(["row.cycle_key", "row.progress"])
    .where("row.channel_id", "=", channelId)
    .where("row.sequence_number", "=", (eb) =>
      eb
        .selectFrom("channel_clip_progress as newest")
        .select((inner) =>
          inner.fn.max<number>("newest.sequence_number").as("latest"),
        )
        .where("newest.channel_id", "=", channelId)
        .where("newest.sequence_number", "<", keptBelow)
        .whereRef("newest.cycle_key", "=", "row.cycle_key"),
    );
}

/**
 * Puts the channel's clip and infomercial progress back to where the entries a
 * regeneration kept left it, by deleting what the deleted ones stored. It goes by their
 * numbers and not by the last entry left, because a purge may have deleted the
 * entry a kept row belongs to.
 */
export async function restoreClipProgress(
  trx: Executor,
  channelId: string,
  deletedEntries: readonly Pick<DeletedEntry, "sequenceNumber">[],
): Promise<void> {
  if (deletedEntries.length === 0) return;
  const first = deletedEntries.reduce(
    (least, { sequenceNumber }) => Math.min(least, sequenceNumber),
    Infinity,
  );
  await trx
    .deleteFrom("channel_clip_progress")
    .where("channel_id", "=", channelId)
    .where("sequence_number", ">=", first)
    .execute();
}

/**
 * Reads the breaks of the given entries in airing order, by entry ID. An entry
 * with none is absent.
 */
export async function readEntryBreaks(
  trx: Executor,
  entryIds: readonly string[],
): Promise<Map<string, StoredBreak[]>> {
  const rows = await trx
    .selectFrom("schedule_entry_breaks as breaks")
    .innerJoin("schedule_break_clips as clips", (join) =>
      join
        .onRef("clips.schedule_entry_id", "=", "breaks.schedule_entry_id")
        .onRef("clips.break_position", "=", "breaks.position"),
    )
    .select([
      "breaks.schedule_entry_id",
      "breaks.offset_ms",
      "clips.position",
      "clips.media_item_id",
      "clips.kind",
      "clips.duration_ms",
    ])
    .where("breaks.schedule_entry_id", "in", jsonIdList(entryIds))
    .orderBy("breaks.schedule_entry_id")
    .orderBy("breaks.position")
    .orderBy("clips.position")
    .execute();
  const byEntry = new Map<string, StoredBreak[]>();
  for (const row of rows) {
    const breaks = byEntry.get(row.schedule_entry_id) ?? [];
    byEntry.set(row.schedule_entry_id, breaks);
    if (row.position === 0) breaks.push({ offsetMs: row.offset_ms, clips: [] });
    breaks.at(-1)?.clips.push({
      mediaItemId: row.media_item_id,
      kind: row.kind,
      durationMs: row.duration_ms,
    });
  }
  return byEntry;
}

/**
 * Deletes the breaks and clips of an entry that start at or after a cut written
 * into it, which never aired. The clip the cut falls in stays, since it aired up
 * to there.
 */
export async function deleteBreaksFrom(
  trx: Executor,
  entry: { id: string; startsAt: number; durationMs: number },
  breaks: readonly StoredBreak[],
  cut: number,
): Promise<void> {
  let clipsMs = 0;
  for (const [breakPosition, { offsetMs, clips }] of breaks.entries()) {
    const programMs = offsetMs ?? entry.durationMs;
    for (const [position, { durationMs }] of clips.entries()) {
      if (entry.startsAt + programMs + clipsMs >= cut) {
        await trx
          .deleteFrom("schedule_break_clips")
          .where("schedule_entry_id", "=", entry.id)
          .where("break_position", "=", breakPosition)
          .where("position", ">=", position)
          .execute();
        // A break goes with its clips, so one that lost them all goes too.
        await trx
          .deleteFrom("schedule_entry_breaks")
          .where("schedule_entry_id", "=", entry.id)
          .where("position", position === 0 ? ">=" : ">", breakPosition)
          .execute();
        return;
      }
      clipsMs += durationMs;
    }
  }
}
