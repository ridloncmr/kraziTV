import {
  type AiringSpan,
  buildPlayoutTimeline,
  type ChannelState,
  cutAtReservations,
  deriveChannelState,
  findAiringAt,
  findPlayoutItemAt,
  type FollowingPlayout,
  type PlayoutCursor,
  type PlayoutEntry,
  type PlayoutItem,
  selectFollowingPlayout,
} from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type {
  ScheduleEntry,
  ScheduleState,
} from "../../schedules/contracts.js";
import {
  listEntriesInWindow,
  loadScheduleState,
} from "../../schedules/persistence/schedule-repository.js";
import {
  findInterruptionStart,
  findPlayoutEntryById,
  hasEntriesAfter,
  listPlayoutEntriesAround,
  listPlayoutEntriesInWindow,
  listReservedTimeRanges,
} from "./playout-repository.js";

// Each read loads exactly what kraziBrain's off-air time and cut derivation
// needs (ADR 0024, ADR 0015) through the caller's executor: a deferred snapshot
// for playout reads, or the transition coordinator's immediate transaction, so
// both answer what airs from the same rows. No read here, and no read
// elsewhere, finds an entry by instant in SQL alone: a cut entry and the
// reservation that cut it both cover the instants after the cut in storage.

type Executor = Kysely<DatabaseSchema>;

/** The schedule a read is answered under: its channel, revision, and anchor. */
interface PlayoutReadScope {
  channelId: string;
  scheduleRevision: number;
  /** Where planned off-air time with no earlier program starts. */
  anchorTime: number;
}

// How many entries after its instant a channel state reads: the next item, or
// where off-air time ends.
const ENTRIES_AFTER_CURRENT = 1;

/**
 * Derives what the channel transmits at `at`, a program or planned off-air
 * time, from the entry around it, the next one, and the reservations still to
 * end.
 */
export async function readChannelStateAt(
  trx: Executor,
  scope: PlayoutReadScope,
  at: number,
): Promise<ChannelState> {
  const entries = await listPlayoutEntriesAround(
    trx,
    scope.channelId,
    at,
    ENTRIES_AFTER_CURRENT,
  );
  return deriveChannelState({
    ...scope,
    reservations: await listRangesFor(trx, scope.channelId, at, entries),
    evaluatedAt: at,
    entries,
  });
}

/**
 * Whether every entry `readChannelStateAt` reads for `at` is stored. An
 * extension only adds entries after the last one, so it cannot change the
 * answer then.
 */
export function isChannelStateStored(
  trx: Executor,
  channelId: string,
  at: number,
): Promise<boolean> {
  return hasEntriesAfter(trx, channelId, at, ENTRIES_AFTER_CURRENT);
}

/**
 * Selects up to `count` contiguous items after the cursor. A program cursor
 * reads from its entry; an off-air cursor from its last instant, which names
 * it. One entry past the count lets the last off-air interval find its end.
 */
export async function readFollowing(
  trx: Executor,
  scope: PlayoutReadScope,
  cursor: PlayoutCursor,
  count: number,
): Promise<FollowingPlayout> {
  const at = await findCursorInstant(trx, scope.channelId, cursor);
  const entries =
    at === undefined
      ? []
      : await listPlayoutEntriesAround(trx, scope.channelId, at, count + 1);
  return selectFollowingPlayout({
    ...scope,
    reservations:
      at === undefined
        ? []
        : await listRangesFor(trx, scope.channelId, at, entries),
    cursor,
    entries,
    count,
  });
}

/**
 * Whether every entry `readFollowing` reads for the cursor is stored, so that
 * an extension cannot change its answer. Nor can it bring back a stale cursor's
 * entry.
 */
export async function isFollowingStored(
  trx: Executor,
  channelId: string,
  cursor: PlayoutCursor,
  count: number,
): Promise<boolean> {
  const at = await findCursorInstant(trx, channelId, cursor);
  return at === undefined || hasEntriesAfter(trx, channelId, at, count + 1);
}

/** Finds the instant a cursor is read from, or undefined when its entry is gone. */
async function findCursorInstant(
  trx: Executor,
  channelId: string,
  cursor: PlayoutCursor,
): Promise<number | undefined> {
  if (cursor.kind === "off_air") return cursor.endsAt - 1;
  const entry = await findPlayoutEntryById(
    trx,
    channelId,
    cursor.scheduleEntryId,
  );
  return entry?.startsAt;
}

/**
 * Lists everything the channel transmits overlapping `[start, end)`,
 * programs and planned off-air time, from the entries in the window and the one
 * on each side of it.
 */
export async function readTimeline(
  trx: Executor,
  scope: PlayoutReadScope,
  start: number,
  end: number,
): Promise<PlayoutItem[]> {
  const byId = new Map<string, PlayoutEntry>();
  for (const entry of [
    ...(await listPlayoutEntriesAround(trx, scope.channelId, start, 1)),
    ...(await listPlayoutEntriesInWindow(trx, scope.channelId, start, end)),
    ...(await listPlayoutEntriesAround(trx, scope.channelId, end - 1, 1)),
  ]) {
    byId.set(entry.id, entry);
  }
  const entries = [...byId.values()].sort((a, b) => a.startsAt - b.startsAt);
  return buildPlayoutTimeline({
    ...scope,
    reservations: await listRangesFor(trx, scope.channelId, start, entries),
    window: { start, end },
    entries,
  });
}

/**
 * Lists the guide-visible entries airing in `[start, end)` in start order,
 * each ending at its cut, so the schedule window and XMLTV show a program an
 * interrupting reservation cut ending there (ADR 0015).
 */
export async function readGuideEntries(
  trx: Executor,
  channelId: string,
  start: number,
  end: number,
): Promise<ScheduleEntry[]> {
  const stored = await listEntriesInWindow(trx, channelId, start, end);
  const cut = cutAtReservations(
    stored,
    await listRangesFor(trx, channelId, start, stored),
  );
  return cut.filter((entry) => entry.endsAt > start);
}

/**
 * Finds what holds the airtime at `at`, a program with its breaks or planned
 * off-air time, with its cut: what an interruption reads. Undefined
 * in an unexplained gap or on a channel with no schedule. A write that
 * replaces a reservation passes its ID as `excludeReservationId`, so neither
 * its range nor its stored programs hide what airs without it.
 */
export async function readAiringAt(
  trx: Executor,
  channelId: string,
  at: number,
  { excludeReservationId }: { excludeReservationId?: string } = {},
): Promise<AiringSpan | undefined> {
  const state = await loadScheduleState(trx, channelId);
  if (state === undefined) return undefined;
  return findAiringSpan(trx, state, at, excludeReservationId);
}

/**
 * Finds the one item airing at `at`, a program's segment, a clip, or planned
 * off-air time, with its cut: what transition revalidation reads. Undefined as
 * `readAiringAt` is.
 */
export async function readPlayoutItemAt(
  trx: Executor,
  channelId: string,
  at: number,
): Promise<PlayoutItem | undefined> {
  const state = await loadScheduleState(trx, channelId);
  if (state === undefined) return undefined;
  return findPlayoutItemAt(await loadAiringInputs(trx, state, at));
}

/** Finds what holds the airtime at `at` under a channel's loaded state, with its cut. */
async function findAiringSpan(
  trx: Executor,
  state: ScheduleState,
  at: number,
  excludeReservationId?: string,
): Promise<AiringSpan | undefined> {
  return findAiringAt(
    await loadAiringInputs(trx, state, at, excludeReservationId),
  );
}

/** Loads what kraziBrain finds the airtime at `at` from. */
async function loadAiringInputs(
  trx: Executor,
  state: ScheduleState,
  at: number,
  excludeReservationId?: string,
): Promise<Parameters<typeof findAiringAt>[0]> {
  const { channelId } = state;
  const entries = await listPlayoutEntriesAround(
    trx,
    channelId,
    at,
    1,
    excludeReservationId,
  );
  return {
    channelId,
    scheduleRevision: state.scheduleRevision,
    anchorTime: state.anchorTime,
    reservations: await listRangesFor(
      trx,
      channelId,
      at,
      entries,
      excludeReservationId,
    ),
    at,
    entries,
  };
}

/**
 * Finds the playout item airing at `at`, a program or planned off-air time,
 * whose end is where regeneration may rebuild from: nothing airing is ever
 * changed by a routine edit (ADR 0003, ADR 0024). A program cut by an
 * interrupting reservation ends at the cut (ADR 0015). Nothing airs at the
 * instant an interrupting reservation starts: everything stored from then on is
 * its programming or what it displaced, all of it regenerable, as when one
 * starting now cuts an entry that itself only starts now. An airing off-air
 * interval ends where an interrupting reservation starts inside it: before that
 * reservation's programs are generated, derivation would merge the off-air time
 * across it. Off-air time at or past the end of coverage is not airing either:
 * that time was never generated, so a reservation ahead only makes lapsed
 * coverage look planned, and gap repair must rebuild from now rather than from
 * past the reservation.
 */
export async function findAiringItem(
  trx: Executor,
  channelId: string,
  at: number,
  options: { excludeReservationId?: string } = {},
): Promise<
  { kind: "program" | "off_air"; startsAt: number; endsAt: number } | undefined
> {
  const { excludeReservationId } = options;
  const startsNow = await findInterruptionStart(
    trx,
    channelId,
    at,
    at,
    excludeReservationId,
  );
  if (startsNow !== undefined) return undefined;
  const state = await loadScheduleState(trx, channelId);
  if (state === undefined) return undefined;
  const airing = await findAiringSpan(trx, state, at, excludeReservationId);
  if (airing === undefined) return undefined;
  if (airing.kind === "off_air" && at >= state.lastGeneratedThrough) {
    return undefined;
  }
  const cutAt =
    airing.kind === "off_air"
      ? await findInterruptionStart(
          trx,
          channelId,
          at + 1,
          airing.endsAt - 1,
          excludeReservationId,
        )
      : undefined;
  return {
    kind: airing.kind,
    startsAt: airing.startsAt,
    endsAt: cutAt ?? airing.endsAt,
  };
}

/**
 * Lists the reservation ranges a read of `entries` from `at` needs: every one
 * ending after the earliest instant either names, so off-air time from `at` on
 * is explained and a reservation ended early still cuts its own program.
 */
async function listRangesFor(
  trx: Executor,
  channelId: string,
  at: number,
  entries: readonly { startsAt: number }[],
  excludeReservationId?: string,
) {
  const after = Math.min(at, ...entries.map((entry) => entry.startsAt));
  return listReservedTimeRanges(trx, channelId, after, excludeReservationId);
}
