import { randomUUID } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import {
  deriveChannelSeed,
  deriveProgrammingSeed,
  findRegenerationBoundary,
  orderFingerprint,
  SCHEDULE_HORIZON_MS,
} from "@krazitv/krazi-brain";
import { assertPositiveSafeInteger } from "@krazitv/process";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import {
  type ImmediateTransactionHooks,
  runImmediateTransaction,
} from "../database/writes/immediate-transaction.js";
import type { RecordSources } from "../database/writes/record-sources.js";
import type {
  AdmissionFailure,
  ChannelAdmission,
  ChannelChunk,
  ChunkResult,
  ChunkStart,
  DeletedEntry,
  EnsureCoverageResult,
  ScheduleChangeReason,
  ScheduleInputChange,
  ScheduleLog,
  ScheduleState,
  WrittenChunk,
} from "./contracts.js";
import {
  checkCoverage,
  clampToLastMutation,
  coverageAfterChunk,
  resolveTarget,
  warnIfGapRepaired,
} from "./schedule-coverage.js";
import {
  recordOrderFingerprints,
  restoreProgress,
  upsertProgress,
} from "./persistence/collection-progress.js";
import {
  insertEntryBreaks,
  restoreClipProgress,
} from "./persistence/breaks/entry-breaks.js";
import { generateInTurns } from "./persistence/breaks/generate-in-turns.js";
import { readProgramBreakPoints } from "./persistence/breaks/program-break-points.js";
import {
  deleteEmptyBlocks,
  insertBlocks,
} from "./persistence/generated-blocks.js";
import { loadProgrammingInputs } from "./persistence/programming-inputs.js";
import { withSharedReads } from "./persistence/shared-reads.js";
import {
  createScheduleState,
  deleteEntriesFrom,
  deleteWithdrawnCutEntries,
  findChannelEnabled,
  findLatestScheduleMutation,
  insertEntries,
  listEnabledChannelIds,
  loadScheduleState,
  markPendingRebuild,
  updateScheduleState,
} from "./persistence/schedule-repository.js";
import {
  findAiringItem,
  readAiringAt,
} from "../playout/persistence/playout-reads.js";
import { findEntryStartsAt } from "../playout/persistence/playout-repository.js";
import { clearUnstartedInterruptions } from "../reservations/persistence/reservation-rows.js";
import {
  programmingTimezoneChange,
  recordTimezoneUnlessNeeded,
} from "./timezone-change.js";

/** What a caller may do while an input change is under way. Neither may throw. */
interface InputChangeListeners<T> {
  /** Given the committed value, so it can act the moment the change stands. */
  onCommitted?: (value: T) => void;
  /**
   * Told of each channel whose airing program was just replaced, once that has
   * committed and without waiting for other channels. Never told of one whose
   * rebuild failed, or whose program had ended by then.
   */
  onInterrupted?: (channelId: string) => void;
}

/** A channel an input change left to rebuild, and the entry to interrupt, if any. */
interface WaitingChannel {
  channelId: string;
  interruptsEntryId: string | null;
}

interface ScheduleServiceOptions extends RecordSources {
  /** Names generated blocks; separate from entry IDs so tests can name each. */
  createBlockId?: (() => string) | undefined;
  /** Caps the entries one transaction inserts; defaults to 500, or 40 with breaks. */
  entriesPerTransaction?: number | undefined;
  /**
   * How long an input change's own transaction goes on starting channels, in
   * milliseconds; a test sets it to split a change or keep it whole.
   */
  inputChangeMs?: number | undefined;
  /**
   * How long a read waits for whole coverage before it takes what there is, in
   * milliseconds; a test shortens it.
   */
  completeReadMs?: number | undefined;
  /** Passed to every immediate transaction; a test pause point. */
  transactionHooks?: ImmediateTransactionHooks | undefined;
  /**
   * The IANA timezone programming rules are evaluated in. Production passes
   * the one startup resolved; suites that set no rule may leave it UTC.
   */
  programmingTimezone?: string | undefined;
  /**
   * Told once an input change to any channel's programming, its buckets
   * included, is applied, since every such change passes through this service.
   * Deleting a channel does not, so the route that does it says so itself. Must
   * not throw.
   */
  onProgrammingChanged?: (() => void) | undefined;
}

// Keeps one transaction's write authority short and one multi-row insert
// under SQLite's bound-variable limit.
const ENTRIES_PER_TRANSACTION = 500;

// An entry with breaks costs far more to plan and store, and a commit at a
// boundary waits for a whole transaction. This many keep one well under the
// quarter of a second a stream can spare (breaks and branding spec 0004).
const ENTRIES_WITH_BREAKS_PER_TRANSACTION = 40;

// What a stream can spare, less what the last channel started may take.
const INPUT_CHANGE_MS = 50;

// Completing a busy channel takes under three seconds. Only changes that never
// stop take longer, and a browser gives up at 45 seconds.
const COMPLETE_READ_MS = 10_000;

/**
 * The only writer of schedule entries and their breaks, generated programming
 * blocks, schedule state, and collection, clip, and infomercial progress, apart
 * from catalog purge, which deletes only entries that have ended and counts them
 * on their blocks, a deleted reservation's aired cut, which is written into the
 * entry it ended, and two input changes this service runs in its own transaction: the maintenance
 * pass's ordering change, which records an order fingerprint, and a progress
 * reset. Every mutation runs in an immediate transaction and reads its
 * effective current time only after acquiring write authority. Schedule
 * windows and previews, which never write, are read through `SchedulePreview`.
 */
export class ScheduleService {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #now: () => number;
  readonly #createId: () => string;
  readonly #createBlockId: () => string;
  readonly #entriesPerTransaction: number;
  readonly #inputChangeMs: number;
  readonly #completeReadMs: number;
  readonly #transactionHooks: ImmediateTransactionHooks | undefined;
  readonly #programmingTimezone: string;
  readonly #onProgrammingChanged: (() => void) | undefined;
  /** Settles once every transaction asked for so far is over. */
  #lastTurn: Promise<unknown> = Promise.resolve();
  /** Settles once the coverage input changes left short is complete. */
  #completing: Promise<void> = Promise.resolve();
  /**
   * The channels whose last chunk left their coverage short, until it is
   * complete. Each is added before that chunk commits, so a read that sees the
   * chunk can always see it here.
   */
  readonly #leftShort = new Set<string>();
  /**
   * How many chunks have left each channel's coverage short. It only grows, so a
   * read can tell that one did meanwhile even if the coverage is complete again.
   */
  readonly #shortChunks = new Map<string, number>();
  #closed = false;

  // Clock, IDs, chunk size, hooks, and timezone are injectable so tests stay deterministic.
  constructor(
    db: Kysely<DatabaseSchema>,
    options: ScheduleServiceOptions = {},
  ) {
    this.#db = db;
    this.#now = options.now ?? Date.now;
    this.#createId = options.createId ?? randomUUID;
    this.#createBlockId = options.createBlockId ?? randomUUID;
    this.#entriesPerTransaction =
      options.entriesPerTransaction ?? ENTRIES_PER_TRANSACTION;
    // A chunk that may insert nothing would loop forever without covering anything.
    assertPositiveSafeInteger(
      this.#entriesPerTransaction,
      "entriesPerTransaction",
    );
    this.#inputChangeMs = options.inputChangeMs ?? INPUT_CHANGE_MS;
    this.#completeReadMs = options.completeReadMs ?? COMPLETE_READ_MS;
    this.#transactionHooks = options.transactionHooks;
    this.#programmingTimezone = options.programmingTimezone ?? "UTC";
    this.#onProgrammingChanged = options.onProgrammingChanged;
  }

  /**
   * Applies the programming timezone at startup: records it when no channel's
   * programming reads it, and otherwise, when it changed, regenerates the
   * channels whose rules, breaks, or infomercials do after their airing entries
   * in one input change.
   * Returns undefined when nothing needed regenerating.
   */
  async applyProgrammingTimezone(log: ScheduleLog) {
    const timeZone = this.#programmingTimezone;
    const needed = await this.#immediate((trx) =>
      recordTimezoneUnlessNeeded(trx, timeZone, this.#now()),
    );
    if (!needed) return undefined;
    return this.applyInputChange(
      log,
      "programming_timezone_changed",
      programmingTimezoneChange(timeZone),
    );
  }

  /** Names the timezone this service evaluates programming rules in. */
  programmingTimezone(): string {
    return this.#programmingTimezone;
  }

  /**
   * Reads the clock this service writes by. Playout reads use it as their
   * only clock, so they evaluate the same time coverage is generated for.
   */
  now(): number {
    return this.#now();
  }

  /**
   * Materializes an enabled channel's schedule at least a full horizon past
   * the effective current time, or through `through` when that is later.
   * Extends in chunks, each its own transaction that re-reads state, so
   * concurrent callers never duplicate or overlap entries and no transaction
   * holds write authority long. Never backfills: coverage that already ended
   * is repaired from the effective current time, leaving the uncovered
   * interval empty.
   */
  async ensureCoverage(
    channelId: string,
    log: ScheduleLog,
    through?: number,
  ): Promise<EnsureCoverageResult> {
    for (;;) {
      const result = await this.#ensureChunk(channelId, log, through);
      if (result.kind !== "extended") return result;
    }
  }

  /** Extends coverage by at most one chunk, in a transaction of its own. */
  async #ensureChunk(
    channelId: string,
    log: ScheduleLog,
    through?: number,
  ): Promise<ChunkResult> {
    const chunk = await this.#immediate((trx) =>
      this.#extendChunk(trx, channelId, log, through),
    );
    this.#noteCoverage(chunk);
    warnIfGapRepaired(chunk, log);
    return chunk.result;
  }

  /**
   * Ensures coverage for every enabled channel, at startup and after catalog
   * scans, so the horizon heals without a timer. Never throws: each failure
   * is logged and the next trigger retries, so one broken channel cannot
   * block the others or the caller.
   */
  async ensureAllEnabled(log: ScheduleLog): Promise<void> {
    let channelIds: string[];
    try {
      channelIds = await listEnabledChannelIds(this.#db);
    } catch (err) {
      log.warn(
        { err },
        "Listing enabled channels for schedule coverage failed",
      );
      return;
    }
    for (const channelId of channelIds) {
      try {
        await this.ensureCoverage(channelId, log);
      } catch (err) {
        log.warn({ channelId, err }, "Ensuring schedule coverage failed");
      }
    }
  }

  /**
   * Rebuilds an enabled channel's future schedule on request: deletes entries
   * from the regeneration boundary, restores progress, and covers the horizon
   * or `through` again. A channel without state simply gets its first
   * schedule. A disabled channel is left untouched, unlike an input change,
   * because nothing about its programming changed.
   */
  async regenerate(
    channelId: string,
    log: ScheduleLog,
    through?: number,
  ): Promise<EnsureCoverageResult> {
    const chunk = await this.#immediate(async (trx): Promise<ChannelChunk> => {
      const admission = await this.#admit(trx, channelId, log, through);
      if (admission.kind !== "admitted") {
        return { channelId, result: admission };
      }
      const { state, effectiveNow, target } = admission;
      return state === undefined
        ? this.#extendAdmitted(trx, channelId, admission)
        : this.#regenerateChunk(trx, state, effectiveNow, target);
    });

    return this.#finishChunk(chunk, "manual", log, through);
  }

  /**
   * Commits a scheduling input write in one immediate transaction with the
   * first chunk of each affected channel there is time for, because no later
   * check could detect a schedule generated from stale programming. Every
   * stream waits for that transaction, so the channels it has no time for are
   * marked in it as waiting, and each is rebuilt in one of its own right after;
   * should that fail, whatever generates for the channel next does it first. A
   * channel that already has a schedule regenerates from its boundary; one
   * without gets its first chunk, and one the user chose to interrupt is rebuilt
   * from the effective time instead, before the others. The change's
   * `afterRegeneration` step runs in the change's own transaction, so only a
   * change of one channel may have one. Returns the change's value once every
   * channel is on its new schedule and reports that programming changed, if any
   * channel's did. The rest of each one's coverage is generated after that, since
   * with many channels it takes longer than a browser waits for an answer.
   */
  async applyInputChange<T>(
    log: ScheduleLog,
    reason: ScheduleChangeReason,
    change: ScheduleInputChange<T>,
    { onCommitted, onInterrupted }: InputChangeListeners<T> = {},
  ): Promise<T> {
    const { value, chunks, waiting } = await this.#immediate(async (trx) => {
      const startedAt = performance.now();
      // Computed before the change runs, when its affected channels are still
      // unknown, so it clamps to the latest mutation on any channel and can
      // never fall behind any of their schedules.
      const effectiveNow = clampToLastMutation(
        this.#now(),
        await findLatestScheduleMutation(trx),
        log,
      );
      const changed = await change(trx, effectiveNow);
      const interrupted = new Set(changed.interruptedChannelIds);
      // Interrupted first: their viewers wait for the new schedule.
      const affected = [
        ...new Set([...interrupted, ...changed.affectedChannelIds]),
      ];
      const chunks: ChannelChunk[] = [];
      await withSharedReads(trx, async () => {
        for (const channelId of affected) {
          const isLate = performance.now() - startedAt >= this.#inputChangeMs;
          if (chunks.length > 0 && isLate) break;
          // Generating many channels in one turn would hold up every stream.
          if (chunks.length > 0) await yieldToEventLoop();
          chunks.push(
            interrupted.has(channelId)
              ? await this.#interruptAfterInput(
                  trx,
                  channelId,
                  log,
                  effectiveNow,
                )
              : await this.#firstChunkAfterInput(
                  trx,
                  channelId,
                  log,
                  effectiveNow,
                ),
          );
        }
      });
      await changed.afterRegeneration?.(
        trx,
        new Set(
          chunks
            .filter((chunk) => chunk.revisionAdvanced)
            .map((chunk) => chunk.channelId),
        ),
      );
      const waiting: WaitingChannel[] = [];
      for (const channelId of affected.slice(chunks.length)) {
        const airing = interrupted.has(channelId)
          ? await readAiringAt(trx, channelId, effectiveNow)
          : undefined;
        const interruptsEntryId =
          airing?.kind === "program" ? airing.scheduleEntryId : null;
        await markPendingRebuild(
          trx,
          channelId,
          interruptsEntryId === null
            ? { kind: "regenerate" }
            : { kind: "interrupt", scheduleEntryId: interruptsEntryId },
          effectiveNow,
        );
        waiting.push({ channelId, interruptsEntryId });
      }
      return { value: changed.value, chunks, waiting };
    });
    onCommitted?.(value);
    for (const chunk of chunks) {
      const { channelId, regeneration } = chunk;
      this.#noteCoverage(chunk);
      if (regeneration?.interruptedFrom !== undefined) {
        onInterrupted?.(channelId);
      }
    }
    for (const channel of waiting) {
      const { channelId } = channel;
      try {
        const { chunk, wasInterrupted } = await this.#immediate((trx) =>
          this.#rebuildWaiting(trx, channel, log),
        );
        chunks.push(chunk);
        this.#noteCoverage(chunk);
        if (wasInterrupted) onInterrupted?.(channelId);
      } catch (err) {
        log.warn(
          { channelId, reason, err },
          "Schedule input change committed but rebuilding a channel failed; its next extension tries again",
        );
      }
    }

    for (const chunk of chunks) {
      if (chunk.result.kind === "extended") {
        this.#completeLater(chunk, reason, log);
      } else {
        await this.#finishChunk(chunk, reason, log);
      }
    }
    if (chunks.length > 0) this.#onProgrammingChanged?.();
    return value;
  }

  /**
   * Completes a channel's coverage once what earlier changes left short is
   * complete. A failure is logged, not thrown: the change already stands, and
   * the next ensure resumes from the committed chunk, as it does for a channel
   * shutdown leaves short.
   */
  #completeLater(
    chunk: ChannelChunk,
    reason: ScheduleChangeReason,
    log: ScheduleLog,
  ): void {
    this.#completing = this.#completing.then(async () => {
      if (this.#closed) return;
      try {
        await this.#finishChunk(chunk, reason, log);
      } catch (err) {
        log.warn(
          { channelId: chunk.channelId, reason, err },
          "Schedule input change committed but completing coverage failed",
        );
      }
    });
  }

  /**
   * Runs a read that must see all of one channel's coverage and may otherwise
   * write nothing, completing first what an input change left short. A change
   * saved during the read may leave it short and complete it again before the
   * read ends, so the read is done again if any chunk left it short meanwhile.
   * While changes keep arriving faster than coverage completes, it settles for
   * what there is after a time, since no answer would be worse. Any other channel is left as it is, and none waits for the channels ahead of
   * it.
   */
  async readComplete<T>(
    channelId: string,
    log: ScheduleLog,
    read: () => Promise<T>,
  ): Promise<T> {
    const startedAt = performance.now();
    const isLate = () => performance.now() - startedAt >= this.#completeReadMs;
    for (;;) {
      // Until complete, even if a change came in meanwhile: the count below
      // would already include its chunk, and could not give it away.
      while (this.#leftShort.has(channelId) && !isLate()) {
        await this.#ensureChunk(channelId, log);
      }
      const before = this.#shortChunks.get(channelId);
      const value = await read();
      if (this.#shortChunks.get(channelId) === before || isLate()) return value;
    }
  }

  /** Forgets a channel as left short once a committed chunk completed it. */
  #noteCoverage({ channelId, result }: ChannelChunk): void {
    if (result.kind !== "extended") this.#leftShort.delete(channelId);
  }

  /** Resolves once the coverage that input changes so far left short is complete. */
  coverageCompleted(): Promise<void> {
    return this.#completing;
  }

  /**
   * Starts completing no more coverage and lets the channel under way finish, so
   * the database can close afterwards.
   */
  async shutdown(): Promise<void> {
    this.#closed = true;
    await this.coverageCompleted();
  }

  /**
   * Rebuilds a channel an input change left waiting, and says whether the entry
   * it was to interrupt is gone. One that something else has rebuilt since, such
   * as a viewer's lookup, has nothing left to do, but may have been interrupted
   * by that.
   */
  async #rebuildWaiting(
    trx: Kysely<DatabaseSchema>,
    { channelId, interruptsEntryId }: WaitingChannel,
    log: ScheduleLog,
  ): Promise<{ chunk: ChannelChunk; wasInterrupted: boolean }> {
    const chunk = await this.#rebuildIfPending(trx, channelId, log);
    return {
      chunk,
      wasInterrupted:
        interruptsEntryId !== null &&
        (await findEntryStartsAt(trx, channelId, interruptsEntryId)) ===
          undefined,
    };
  }

  /** Rebuilds a channel whose schedule still waits for it. */
  async #rebuildIfPending(
    trx: Kysely<DatabaseSchema>,
    channelId: string,
    log: ScheduleLog,
  ): Promise<ChannelChunk> {
    const state = await loadScheduleState(trx, channelId);
    if (state?.pendingRebuild === null) {
      return { channelId, result: { kind: "extended" } };
    }
    const effectiveNow = clampToLastMutation(
      this.#now(),
      state?.updatedAt,
      log,
      { channelId },
    );
    return this.#firstChunkAfterInput(trx, channelId, log, effectiveNow);
  }

  /**
   * Applies an input change to one affected channel: a channel that already
   * has a schedule regenerates from its boundary toward a full horizon, and
   * one without gets its first chunk.
   */
  async #firstChunkAfterInput(
    trx: Kysely<DatabaseSchema>,
    channelId: string,
    log: ScheduleLog,
    effectiveNow: number,
  ): Promise<ChannelChunk> {
    const state = await loadScheduleState(trx, channelId);
    if (state === undefined) {
      return this.#extendChunk(trx, channelId, log, undefined, effectiveNow);
    }
    return this.#regenerateChunk(
      trx,
      state,
      effectiveNow,
      effectiveNow + SCHEDULE_HORIZON_MS,
    );
  }

  /**
   * Applies an input change to a channel whose airing entry the user chose
   * to interrupt. A channel without a schedule has nothing airing, so it
   * gets its first chunk as any input change gives it.
   */
  async #interruptAfterInput(
    trx: Kysely<DatabaseSchema>,
    channelId: string,
    log: ScheduleLog,
    effectiveNow: number,
  ): Promise<ChannelChunk> {
    const state = await loadScheduleState(trx, channelId);
    if (state === undefined) {
      return this.#firstChunkAfterInput(trx, channelId, log, effectiveNow);
    }
    return this.#interruptChunk(
      trx,
      state,
      effectiveNow,
      effectiveNow + SCHEDULE_HORIZON_MS,
    );
  }

  /**
   * Finishes a channel's coverage after its first chunk committed and logs
   * what happened. A repaired gap is warned about first, with its uncovered
   * interval, so the repair is recorded even if completing coverage then
   * fails. A manual request that regenerated nothing has nothing to log.
   */
  async #finishChunk(
    chunk: ChannelChunk,
    reason: ScheduleChangeReason,
    log: ScheduleLog,
    through?: number,
  ): Promise<EnsureCoverageResult> {
    const { channelId, regeneration } = chunk;
    warnIfGapRepaired(chunk, log);
    const result =
      chunk.result.kind === "extended"
        ? await this.ensureCoverage(channelId, log, through)
        : chunk.result;
    if (reason === "manual" && regeneration === undefined) return result;
    log.info(
      { channelId, reason, ...regeneration, result },
      reason === "manual"
        ? "Regenerated schedule"
        : "Applied schedule input change",
    );
    return result;
  }

  /**
   * Rebuilds a scheduled channel as an input change asked for: from its
   * regeneration boundary, unless one still waiting was to interrupt what airs.
   * Any later program than the one the owner chose to stop plays to its end.
   */
  async #regenerateChunk(
    trx: Kysely<DatabaseSchema>,
    state: ScheduleState,
    effectiveNow: number,
    target: number,
  ): Promise<ChannelChunk> {
    const { channelId, pendingRebuild } = state;
    const airing =
      pendingRebuild?.kind === "interrupt"
        ? await readAiringAt(trx, channelId, effectiveNow)
        : undefined;
    return airing?.kind === "program" &&
      pendingRebuild?.kind === "interrupt" &&
      airing.scheduleEntryId === pendingRebuild.scheduleEntryId
      ? this.#interruptChunk(trx, state, effectiveNow, target)
      : this.#rebuildFromBoundary(trx, state, effectiveNow, target);
  }

  /**
   * Rebuilds a scheduled channel from the regeneration boundary in the
   * caller's transaction. What airs is never touched (ADR 0003, ADR 0024):
   * entries from the end of the airing program or planned off-air time, or from
   * now when nothing airs, are replaced. A withdrawn cut's entries are
   * deleted first, so they cannot hide the restored airing item, and any
   * entry starting after now but before the boundary goes too: only a
   * withdrawn cut or a deleted early end leaves one (ADR 0015).
   */
  async #rebuildFromBoundary(
    trx: Kysely<DatabaseSchema>,
    state: ScheduleState,
    effectiveNow: number,
    target: number,
  ): Promise<ChannelChunk> {
    const withdrawn = await deleteWithdrawnCutEntries(
      trx,
      state.channelId,
      effectiveNow,
    );
    const airing = await findAiringItem(trx, state.channelId, effectiveNow);
    const boundary = findRegenerationBoundary(airing, effectiveNow);
    return this.#rebuildChunk(
      trx,
      state,
      {
        deleteFrom: Math.min(boundary, effectiveNow + 1),
        startsAt: boundary,
        alreadyDeleted: withdrawn,
      },
      effectiveNow,
      target,
    );
  }

  /**
   * Rebuilds a scheduled channel from the effective time, replacing the
   * entry airing now. Only a user's explicit choice reaches this (the ADR
   * 0003 amendment): the airing entry and every later one are deleted and
   * their progress restored, and the interval from the deleted entry's start
   * to now is left empty, in the past. A special that cut the replaced entry
   * no longer cuts anything, so its interrupting flag is cleared.
   */
  async #interruptChunk(
    trx: Kysely<DatabaseSchema>,
    state: ScheduleState,
    effectiveNow: number,
    target: number,
  ): Promise<ChannelChunk> {
    const airing = await readAiringAt(trx, state.channelId, effectiveNow);
    const program = airing?.kind === "program" ? airing : undefined;
    await clearUnstartedInterruptions(trx, state.channelId, effectiveNow);
    return this.#rebuildChunk(
      trx,
      state,
      {
        deleteFrom: program?.startsAt ?? effectiveNow,
        startsAt: effectiveNow,
        interruptedFrom: program?.startsAt,
      },
      effectiveNow,
      target,
    );
  }

  /**
   * Deletes the channel's entries starting at or after `span.deleteFrom`,
   * works out where every collection resumes, and generates one chunk from
   * `span.startsAt` if the channel is enabled and schedulable. State is
   * written, and both revisions advance once, only if an entry was deleted
   * or inserted. Callers choose the positions; this never decides what may
   * be replaced.
   */
  async #rebuildChunk(
    trx: Kysely<DatabaseSchema>,
    state: ScheduleState,
    span: {
      deleteFrom: number;
      startsAt: number;
      interruptedFrom?: number;
      /** Entries the caller already deleted, whose progress restores here too. */
      alreadyDeleted?: DeletedEntry[];
    },
    effectiveNow: number,
    target: number,
  ): Promise<ChannelChunk> {
    const { channelId } = state;
    const { startsAt: boundary } = span;
    const deleted = [
      ...(span.alreadyDeleted ?? []),
      ...(await deleteEntriesFrom(trx, channelId, span.deleteFrom)),
    ];
    await restoreProgress(trx, channelId, deleted, effectiveNow);
    await restoreClipProgress(trx, channelId, deleted);
    await deleteEmptyBlocks(trx, channelId, span.deleteFrom);

    const written = (await findChannelEnabled(trx, channelId))
      ? await this.#writeChunk(
          trx,
          channelId,
          {
            seed: state.seed,
            programmingSeed: state.programmingSeed,
            rebuildCount: state.rebuildCount,
            startsAt: boundary,
            nextSequenceNumber: state.nextSequenceNumber,
            recordsOrder: true,
            replaced: deleted,
          },
          target,
          effectiveNow,
        )
      : undefined;
    const chunk = written?.kind === "written" ? written : undefined;
    const insertedEntryCount = chunk?.insertedEntryCount ?? 0;
    const changed = deleted.length > 0 || insertedEntryCount > 0;
    const next: ScheduleState = {
      ...state,
      lastGeneratedThrough: chunk?.lastGeneratedThrough ?? boundary,
      nextSequenceNumber: chunk?.nextSequenceNumber ?? state.nextSequenceNumber,
      scheduleRevision: state.scheduleRevision + (changed ? 1 : 0),
      programmingRevision: state.programmingRevision + (changed ? 1 : 0),
      pendingRebuild: null,
      updatedAt: effectiveNow,
    };
    // With nothing deleted, coverage already ends at or before the boundary,
    // so an untouched schedule keeps its state: a lapsed channel that cannot
    // be scheduled must keep where its coverage truly ended.
    if (changed) await updateScheduleState(trx, next);
    else if (state.pendingRebuild !== null) {
      await updateScheduleState(trx, { ...state, pendingRebuild: null });
    }

    return {
      channelId,
      result:
        written === undefined
          ? { kind: "disabled" }
          : written.kind === "written"
            ? coverageAfterChunk(next, target)
            : written,
      revisionAdvanced: changed,
      regeneration: {
        boundary,
        ...(span.interruptedFrom === undefined
          ? {}
          : { interruptedFrom: span.interruptedFrom }),
        deletedEntryCount: deleted.length,
        insertedEntryCount,
        // Generating past where coverage had already ended repairs a gap.
        ...(insertedEntryCount > 0 && state.lastGeneratedThrough < boundary
          ? { uncoveredFrom: state.lastGeneratedThrough }
          : {}),
      },
    };
  }

  /**
   * Generates and commits at most one chunk from where coverage ends. The
   * first chunk creates the channel's state, anchored at the effective time.
   * Coverage that already ended is repaired instead: regenerated from the
   * effective time, so a lapse of any length costs one fresh horizon. An
   * input change passes its own effective time, which already accounts for
   * every channel's last mutation.
   */
  async #extendChunk(
    trx: Kysely<DatabaseSchema>,
    channelId: string,
    log: ScheduleLog,
    through: number | undefined,
    inputTime?: number,
  ): Promise<ChannelChunk> {
    const admission = await this.#admit(
      trx,
      channelId,
      log,
      through,
      inputTime,
    );
    if (admission.kind !== "admitted") {
      return { channelId, result: admission };
    }
    return this.#extendAdmitted(trx, channelId, admission);
  }

  /**
   * Extends an admitted channel by one chunk, repairs it from the effective
   * time when its coverage already ended, or rebuilds it when an input change
   * left it waiting. Split from admission so
   * `regenerate` can give a channel without state its first chunk without
   * admitting it twice.
   */
  async #extendAdmitted(
    trx: Kysely<DatabaseSchema>,
    channelId: string,
    { state, effectiveNow, target }: ChannelAdmission,
  ): Promise<ChannelChunk> {
    const settled = (result: ChunkResult): ChannelChunk => ({
      channelId,
      result,
    });
    if (
      state !== undefined &&
      (state.pendingRebuild !== null ||
        state.lastGeneratedThrough <= effectiveNow)
    ) {
      return this.#regenerateChunk(trx, state, effectiveNow, target);
    }
    const coverage = checkCoverage(state, target);
    if (coverage !== undefined) return settled(coverage);

    const anchorTime = state?.anchorTime ?? effectiveNow;
    const seed = state?.seed ?? deriveChannelSeed(channelId, anchorTime);
    const programmingSeed =
      state?.programmingSeed ?? deriveProgrammingSeed(channelId, anchorTime);
    const rebuildCount = state?.rebuildCount ?? 0;
    const written = await this.#writeChunk(
      trx,
      channelId,
      {
        seed,
        programmingSeed,
        rebuildCount,
        startsAt: state?.lastGeneratedThrough ?? anchorTime,
        nextSequenceNumber: state?.nextSequenceNumber ?? 0,
        recordsOrder: state === undefined,
        replaced: [],
      },
      target,
      effectiveNow,
    );
    if (written.kind === "unschedulable") return settled(written);

    const next: ScheduleState = {
      channelId,
      seed,
      anchorTime,
      lastGeneratedThrough: written.lastGeneratedThrough,
      nextSequenceNumber: written.nextSequenceNumber,
      scheduleRevision: (state?.scheduleRevision ?? 0) + 1,
      // An extension appends what a preview already generated and showed, so
      // only a channel's first chunk changes its planned programming.
      programmingRevision: state?.programmingRevision ?? 1,
      programmingSeed,
      rebuildCount,
      pendingRebuild: null,
      updatedAt: effectiveNow,
    };
    await (state === undefined
      ? createScheduleState(trx, next)
      : updateScheduleState(trx, next));
    return {
      ...settled(coverageAfterChunk(next, target)),
      revisionAdvanced: true,
    };
  }

  /**
   * Generates one bounded chunk toward `target` from the channel's
   * assignments, continuing its latest turn, and commits the new blocks,
   * their entries with their breaks, and collection, clip, and infomercial
   * progress, and, when the chunk starts what the schedule will air, the order
   * each metadata mode followed. Leaves schedule state to the caller, which alone
   * knows whether the revision advances.
   */
  async #writeChunk(
    trx: Kysely<DatabaseSchema>,
    channelId: string,
    start: ChunkStart,
    target: number,
    effectiveNow: number,
  ): Promise<WrittenChunk> {
    const { collections, ...inputs } = await loadProgrammingInputs(
      trx,
      channelId,
      start.startsAt,
    );
    const generated = await generateInTurns(
      {
        channelSeed: start.seed,
        programmingSeed: start.programmingSeed,
        rebuildCount: start.rebuildCount,
        ...inputs,
        timeZone: this.#programmingTimezone,
        startsAt: start.startsAt,
        through: target,
        nextSequenceNumber: start.nextSequenceNumber,
        maxEntries:
          inputs.breaks === undefined
            ? this.#entriesPerTransaction
            : Math.min(
                this.#entriesPerTransaction,
                ENTRIES_WITH_BREAKS_PER_TRANSACTION,
              ),
        createBlockId: this.#createBlockId,
      },
      (mediaItemIds) => readProgramBreakPoints(trx, mediaItemIds),
    );
    if (generated.kind === "unschedulable") return generated;
    if (generated.generatedThrough < target) {
      this.#leftShort.add(channelId);
      this.#shortChunks.set(
        channelId,
        (this.#shortChunks.get(channelId) ?? 0) + 1,
      );
    }

    await insertBlocks(trx, channelId, generated.blocks, effectiveNow);
    const entryIds = await insertEntries(
      trx,
      channelId,
      generated.entries,
      start.replaced,
      this.#createId,
      effectiveNow,
    );
    await insertEntryBreaks(
      trx,
      channelId,
      generated.entries,
      entryIds,
      effectiveNow,
    );
    await upsertProgress(trx, channelId, generated.progress, effectiveNow);
    if (start.recordsOrder) {
      await recordOrderFingerprints(
        trx,
        channelId,
        collections.flatMap(({ members, ...scope }) => {
          const fingerprint = orderFingerprint(members, scope.playbackMode);
          return fingerprint === null ? [] : [{ ...scope, fingerprint }];
        }),
        effectiveNow,
      );
    }
    return {
      kind: "written",
      lastGeneratedThrough: generated.generatedThrough,
      nextSequenceNumber: generated.nextSequenceNumber,
      insertedEntryCount: generated.entries.length,
    };
  }

  /**
   * Returns the first check that refuses generation for a channel (unknown,
   * disabled, or a target past the request limit) or its state, effective
   * time, and target. An input change passes its own effective time, which
   * already accounts for every channel's last mutation; otherwise the clock
   * is clamped to this channel's last mutation.
   */
  async #admit(
    trx: Kysely<DatabaseSchema>,
    channelId: string,
    log: ScheduleLog,
    through: number | undefined,
    inputTime?: number,
  ): Promise<ChannelAdmission | AdmissionFailure> {
    const enabled = await findChannelEnabled(trx, channelId);
    if (enabled === undefined) return { kind: "channel_not_found" };
    if (!enabled) return { kind: "disabled" };
    const state = await loadScheduleState(trx, channelId);
    const effectiveNow =
      inputTime ??
      clampToLastMutation(this.#now(), state?.updatedAt, log, { channelId });
    const target = resolveTarget(effectiveNow, through);
    if (typeof target !== "number") return target;
    return { kind: "admitted", state, effectiveNow, target };
  }

  /**
   * Runs `work` holding write authority, with the hooks every mutation shares.
   * One runs at a time, with a turn of the event loop after each, so a stream
   * that needs the database never waits behind more than one of them.
   */
  #immediate<T>(work: (trx: Kysely<DatabaseSchema>) => Promise<T>): Promise<T> {
    const turn = this.#lastTurn.then(() =>
      runImmediateTransaction(this.#db, work, {
        hooks: this.#transactionHooks,
      }),
    );
    this.#lastTurn = turn.catch(() => undefined).then(() => yieldToEventLoop());
    return turn;
  }
}
