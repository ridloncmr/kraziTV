import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type {
  AssignmentMember,
  MarathonSettings,
  PlaybackMode,
  ProgrammingAssignment,
  ScheduleMedia,
  StretchSetting,
} from "@krazitv/krazi-brain";
import { NoResultError, type Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import type { MediaItemStatus } from "../../database/schema/media-item-table.js";
import type { ProgrammingAssignmentMemberTable } from "../../database/schema/programming-assignment-member-table.js";
import type {
  ProgrammingSourceAssignmentTable,
  StretchKind,
} from "../../database/schema/programming-source-assignment-table.js";
import {
  effectiveContentIdentity,
  effectiveMetadata,
  METADATA_COLUMNS,
  type MetadataColumns,
} from "../../media-items/persistence/effective-metadata.js";
import { isPassedOver } from "../../media-collections/persistence/passed-over-members.js";
import { selectWithMetadata } from "../../media-items/persistence/media-item-repository.js";
import { sharedReads } from "./shared-reads.js";

type Executor = Kysely<DatabaseSchema>;

/** Reads the members a collection offers scheduling, in saved membership order. */
export type MemberReader = (
  trx: Executor,
  mediaCollectionId: string,
) => Promise<ScheduleMedia[]>;

/**
 * Resolves the channel's assignments into what kraziPlan generates from, in
 * saved assignment order: each member in saved member order, a collection
 * with its members in saved membership order, each item with its effective
 * ordering facts. A caller that needs less of a collection than every member
 * gives its own `readMembers`.
 */
export async function loadProgrammingAssignments(
  trx: Executor,
  channelId: string,
  readMembers: MemberReader = loadCollectionMembers,
): Promise<ProgrammingAssignment[]> {
  const rows = await trx
    .selectFrom("programming_source_assignments")
    .selectAll()
    .where("channel_id", "=", channelId)
    .orderBy("assignment_order")
    .orderBy("id")
    .execute();
  const members = await trx
    .selectFrom("programming_assignment_members")
    .selectAll()
    .where("assignment_id", "in", jsonIdList(rows.map((row) => row.id)))
    .orderBy("position")
    .execute();
  const membersByAssignment = Map.groupBy(
    members,
    (member) => member.assignment_id,
  );
  // One statement per file held the event loop for over half a second at 1,000.
  const files = await loadScheduleMedia(
    trx,
    members.flatMap((member) => member.media_item_id ?? []),
  );
  const filesById = new Map(files.map((file) => [file.id, file]));
  const assignments: ProgrammingAssignment[] = [];
  for (const row of rows) {
    const resolved: AssignmentMember[] = [];
    for (const member of membersByAssignment.get(row.id) ?? []) {
      resolved.push(await resolveMember(trx, member, filesById, readMembers));
    }
    assignments.push({
      id: row.id,
      participation: row.participation,
      playbackMode: row.playback_mode,
      ...toAssignmentStretches(row),
      members: resolved,
    });
  }
  return assignments;
}

/**
 * Returns the mode the channel's assignment plays one of its collections
 * in, or undefined unless that assignment holds the collection.
 */
export async function findAssignedCollectionMode(
  trx: Executor,
  member: {
    channelId: string;
    assignmentId: string;
    mediaCollectionId: string;
  },
): Promise<PlaybackMode | undefined> {
  const row = await trx
    .selectFrom("programming_assignment_members as member")
    .innerJoin(
      "programming_source_assignments as assignment",
      "assignment.id",
      "member.assignment_id",
    )
    .select("assignment.playback_mode")
    .where("member.channel_id", "=", member.channelId)
    .where("member.assignment_id", "=", member.assignmentId)
    .where("member.media_collection_id", "=", member.mediaCollectionId)
    .executeTakeFirst();
  return row?.playback_mode ?? undefined;
}

/** How many members one read takes; 20,000 in one held the event loop for 0.4 s. */
const MEMBERS_PER_READ = 4_000;

const sharedMembers = sharedReads<ScheduleMedia[]>();

/**
 * Loads a collection's members in saved membership order, as scheduling sees
 * them, those programming passes over included and marked. Callers must not
 * change the list, which `withSharedReads` may hand to several of them.
 */
export async function loadCollectionMembers(
  trx: Executor,
  mediaCollectionId: string,
): Promise<ScheduleMedia[]> {
  const shared = sharedMembers(trx);
  const known = shared.get(mediaCollectionId);
  if (known !== undefined) return known;
  // The first channel reads for them all, so many collections in one go would
  // hold the event loop as one large collection does.
  await yieldToEventLoop();
  const members = await readCollectionMembers(trx, mediaCollectionId);
  shared.set(mediaCollectionId, members);
  return members;
}

/**
 * Reads a collection's members for `loadCollectionMembers`. The event loop gets a
 * turn after each full read, so streams keep writing while a large collection
 * loads; the caller's transaction keeps the reads consistent.
 */
async function readCollectionMembers(
  trx: Executor,
  mediaCollectionId: string,
): Promise<ScheduleMedia[]> {
  const loaded: ScheduleMedia[] = [];
  let lastPosition = -1;
  for (;;) {
    const members = await selectScheduleMedia(trx)
      .innerJoin(
        "media_collection_items",
        "media_collection_items.media_item_id",
        "media_items.id",
      )
      .innerJoin(
        "media_collections",
        "media_collections.id",
        "media_collection_items.media_collection_id",
      )
      .select("media_collection_items.position")
      .select((eb) => isPassedOver(eb).as("is_passed_over"))
      .where(
        "media_collection_items.media_collection_id",
        "=",
        mediaCollectionId,
      )
      .where("media_collection_items.position", ">", lastPosition)
      .orderBy("media_collection_items.position")
      .limit(MEMBERS_PER_READ)
      .execute();
    for (const member of members) {
      loaded.push(toScheduleMedia(member, Boolean(member.is_passed_over)));
      lastPosition = member.position;
    }
    if (members.length < MEMBERS_PER_READ) return loaded;
    await yieldToEventLoop();
  }
}

/**
 * Loads media items as scheduling sees them, in the order `mediaItemIds`
 * names them, repeats included; an unknown ID is left out.
 */
export async function loadScheduleMedia(
  trx: Executor,
  mediaItemIds: readonly string[],
): Promise<ScheduleMedia[]> {
  if (mediaItemIds.length === 0) return [];
  const rows = await selectScheduleMedia(trx)
    .where("media_items.id", "in", jsonIdList([...new Set(mediaItemIds)]))
    .execute();
  const byId = new Map(rows.map((row) => [row.id, toScheduleMedia(row)]));
  return mediaItemIds.flatMap((id) => byId.get(id) ?? []);
}

// Resolves one member row's media, a file from those already read. The table
// check makes the named source column non-null and its foreign key guarantees
// the row, so a file that was not read is corruption and fails the load.
async function resolveMember(
  trx: Executor,
  member: Pick<
    ProgrammingAssignmentMemberTable,
    "media_collection_id" | "media_item_id"
  >,
  filesById: ReadonlyMap<string | null, ScheduleMedia>,
  readMembers: MemberReader,
): Promise<AssignmentMember> {
  if (member.media_collection_id !== null) {
    return {
      kind: "collection",
      mediaCollectionId: member.media_collection_id,
      members: await readMembers(trx, member.media_collection_id),
    };
  }
  const media = filesById.get(member.media_item_id);
  if (media === undefined) {
    throw new NoResultError(selectScheduleMedia(trx).toOperationNode());
  }
  return { kind: "media_item", media };
}

/** A stretch as an assignment's three columns store it. */
interface StretchColumns {
  kind: StretchKind;
  min: number;
  max: number | null;
}

/**
 * Reads a stretch from its columns: a count or minutes in `min`, and `max`
 * for a range only. The only decoder of stored stretches, assignment and
 * rule source alike, so every reader agrees on what a valid row is; the
 * table checks make any other shape corruption.
 */
export function toStretch({ kind, min, max }: StretchColumns): StretchSetting {
  switch (kind) {
    case "programs":
      return { kind, count: min };
    case "airtime":
      return { kind, minutes: min };
    case "airtime_range":
      if (max === null) throw new Error("An airtime range has no maximum");
      return { kind, minMinutes: min, maxMinutes: max };
  }
}

/**
 * Reads an assignment's ordinary stretch and its marathon stretch, which is
 * null when its columns are, as they are together while disabled.
 */
export function toAssignmentStretches(
  row: Pick<
    ProgrammingSourceAssignmentTable,
    | "ordinary_kind"
    | "ordinary_min"
    | "ordinary_max"
    | "marathon_kind"
    | "marathon_min"
    | "marathon_max"
  >,
): { ordinary: StretchSetting; marathon: StretchSetting | null } {
  return {
    ordinary: toStretch({
      kind: row.ordinary_kind,
      min: row.ordinary_min,
      max: row.ordinary_max,
    }),
    marathon:
      row.marathon_kind === null || row.marathon_min === null
        ? null
        : toStretch({
            kind: row.marathon_kind,
            min: row.marathon_min,
            max: row.marathon_max,
          }),
  };
}

/** The marathon controls of a channel that has saved none. */
const DEFAULT_MARATHON_SETTINGS: MarathonSettings = Object.freeze({
  chancePercent: 0,
  minOrdinaryRounds: 2,
});

/**
 * Loads a channel's marathon chance and cooldown, or the defaults, which
 * keep marathons off, when it has saved none.
 */
export async function loadMarathonSettings(
  trx: Executor,
  channelId: string,
): Promise<MarathonSettings> {
  const row = await trx
    .selectFrom("channel_programming_settings")
    .select(["marathon_chance_percent", "marathon_min_ordinary_rounds"])
    .where("channel_id", "=", channelId)
    .executeTakeFirst();
  return row === undefined
    ? DEFAULT_MARATHON_SETTINGS
    : {
        chancePercent: row.marathon_chance_percent,
        minOrdinaryRounds: row.marathon_min_ordinary_rounds,
      };
}

/**
 * Records one programming configuration write on the channel, creating its
 * settings row with the default marathon controls when it has none, so a
 * preview read before the write reports an older revision.
 */
export async function recordConfigurationChange(
  trx: Executor,
  channelId: string,
  now: number,
): Promise<void> {
  await trx
    .insertInto("channel_programming_settings")
    .values({
      channel_id: channelId,
      marathon_chance_percent: DEFAULT_MARATHON_SETTINGS.chancePercent,
      marathon_min_ordinary_rounds: DEFAULT_MARATHON_SETTINGS.minOrdinaryRounds,
      configuration_revision: 1,
      created_at: now,
      updated_at: now,
    })
    .onConflict((conflict) =>
      conflict.column("channel_id").doUpdateSet((eb) => ({
        configuration_revision: eb("configuration_revision", "+", 1),
        updated_at: now,
      })),
    )
    .execute();
}

/** Reads how many programming configuration writes the channel has had; 0 before any. */
export async function loadConfigurationRevision(
  trx: Executor,
  channelId: string,
): Promise<number> {
  const row = await trx
    .selectFrom("channel_programming_settings")
    .select("configuration_revision")
    .where("channel_id", "=", channelId)
    .executeTakeFirst();
  return row?.configuration_revision ?? 0;
}

/** Writes a stretch as the columns `toStretch` reads back. */
export function toStretchColumns(stretch: StretchSetting): StretchColumns {
  switch (stretch.kind) {
    case "programs":
      return { kind: stretch.kind, min: stretch.count, max: null };
    case "airtime":
      return { kind: stretch.kind, min: stretch.minutes, max: null };
    case "airtime_range":
      return {
        kind: stretch.kind,
        min: stretch.minMinutes,
        max: stretch.maxMinutes,
      };
  }
}

// Starts a read of the item columns and metadata a ScheduleMedia needs,
// through the Media Library's join, so scheduling sees the facts it shows.
function selectScheduleMedia(trx: Executor) {
  return selectWithMetadata(trx)
    .select([
      "media_items.id",
      "media_items.title as item_title",
      "media_items.status",
      "media_items.duration_ms",
    ])
    .select(METADATA_COLUMNS);
}

// Narrows a collection member or single item to the facts kraziBrain
// schedules from, so both member kinds hand it the same shape. Ordering
// facts go through effectiveMetadata and effectiveContentIdentity, so a
// correction wins here exactly as it does in the Media Library. An extra is
// never matched as an episode or movie, so it carries none. Only a
// collection's member can be passed over: the owner names a single item.
function toScheduleMedia(
  row: MetadataColumns & {
    id: string;
    item_title: string;
    status: MediaItemStatus;
    duration_ms: number | null;
  },
  isPassedOver = false,
): ScheduleMedia {
  const metadata = effectiveMetadata(row);
  const extra = metadata.matchState === "extra";
  return {
    id: row.id,
    title: row.item_title,
    status: row.status,
    durationMs: row.duration_ms,
    seriesTmdbId: extra ? null : effectiveContentIdentity(row).seriesTmdbId,
    seriesName: extra ? null : metadata.seriesName,
    seasonNumber: extra ? null : metadata.seasonNumber,
    episodeNumber: extra ? null : metadata.episodeNumber,
    releaseDate: extra ? null : metadata.releaseDate,
    isPassedOver,
  };
}
