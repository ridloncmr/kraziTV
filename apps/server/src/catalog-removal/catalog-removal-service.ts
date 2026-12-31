import type { ScheduledTask, TimerScheduler } from "@krazitv/signal";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import type { BreakScanService } from "../break-scan/break-scan-service.js";
import type { CollectionMaintenance } from "../media-collections/maintenance/collection-maintenance.js";
import type { ScheduleLog } from "../schedules/contracts.js";
import { effectiveNow } from "../schedules/schedule-coverage.js";
import { findLatestScheduleMutation } from "../schedules/persistence/schedule-repository.js";
import type { ScheduleService } from "../schedules/schedule-service.js";
import type {
  CatalogRemoval,
  CatalogRemovalImpact,
  CatalogRemovalOutcome,
  CatalogRemovalRefusal,
  CatalogRemovalRequest,
  CatalogRemovalTarget,
  ImpactRead,
  RemovedPathReclaim,
} from "./contracts.js";
import { readRemovalImpact } from "./impact/removal-impact.js";
import { purgeRemovedMedia } from "./purge/purge-removed-media.js";
import { removeFromCatalog } from "./writes/remove-from-catalog.js";

interface CatalogRemovalServiceOptions {
  schedules: ScheduleService;
  /** Whether a root has a scan job that has not finished; read from the scanner's memory. */
  isScanning: (rootId: string) => boolean;
  /** Asked for a pass after a removal commits; the removal itself already left every collection. */
  collections: Pick<CollectionMaintenance, "request">;
  /** Told what left after a removal commits, so no check goes on decoding it. */
  breakScans: Pick<BreakScanService, "stopRemoved">;
  timers: TimerScheduler;
}

// Longer than the eight seconds a channel stream worker has to change programs.
// A big removal can hold one up for most of them, and a purge holds the database
// connection the worker needs too.
const PURGE_DELAY_MS = 10_000;

/**
 * Removes media from the catalog as one schedule input change: the impact
 * check, the catalog writes, and every affected channel's regeneration commit
 * together or not at all, so nothing removed is ever scheduled again. The purge
 * follows later on its own, since all it deletes is history nobody is shown, and
 * a long one would keep channels from changing programs. The preview runs the
 * same impact read without writing.
 */
export class CatalogRemovalService {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #schedules: ScheduleService;
  readonly #isScanning: (rootId: string) => boolean;
  readonly #collections: Pick<CollectionMaintenance, "request">;
  readonly #breakScans: CatalogRemovalServiceOptions["breakScans"];
  readonly #timers: TimerScheduler;
  /** Removals still at work; a purge waits until there are none. */
  #removing = 0;
  #purgeTimer: ScheduledTask | undefined;
  /** The latest purge a removal started, for shutdown to wait on. */
  #purging: Promise<void> = Promise.resolve();
  /** Stops that purge between two of its transactions. */
  #purgeStop = new AbortController();
  #closed = false;

  // The scan check is a function so this domain never depends on how scans run.
  constructor(
    db: Kysely<DatabaseSchema>,
    options: CatalogRemovalServiceOptions,
  ) {
    this.#db = db;
    this.#schedules = options.schedules;
    this.#isScanning = options.isScanning;
    this.#collections = options.collections;
    this.#breakScans = options.breakScans;
    this.#timers = options.timers;
  }

  /**
   * Starts no purge after a removal any more and lets a running one finish the
   * transaction it is in, so the database can close afterwards. Startup purges
   * what is left.
   */
  async shutdown(): Promise<void> {
    this.#closed = true;
    this.#holdPurge();
    await this.#purging;
  }

  /**
   * Cancels the purge that is waiting to start, or stops the one running at its
   * next transaction, so none follows a removal straight away.
   */
  #holdPurge(): void {
    this.#purgeTimer?.cancel();
    this.#purgeStop.abort();
  }

  /**
   * Purges once every channel the removals held up has changed programs. The
   * last of several removals to end starts the wait, and one purge then does
   * for them all. A refused one starts it too, since it held an earlier one's
   * purge.
   */
  #purgeLater(log: ScheduleLog): void {
    if (this.#closed || this.#removing > 0) return;
    this.#purgeTimer = this.#timers.setTimeout(() => {
      this.#purgeStop = new AbortController();
      this.#purging = this.purge(log, this.#purgeStop.signal);
    }, PURGE_DELAY_MS);
  }

  /**
   * Reports what removing `target` now would do, or its refusal, in one
   * deferred snapshot that never writes. Evaluated at the time a removal
   * would use: the schedule clock, never earlier than the last mutation.
   */
  async preview(target: CatalogRemovalTarget): Promise<ImpactRead> {
    return this.#db.transaction().execute(async (trx) => {
      const now = effectiveNow(
        this.#schedules.now(),
        await findLatestScheduleMutation(trx),
      );
      return readRemovalImpact(trx, target, now, this.#isScanning);
    });
  }

  /**
   * Purges removed media whose airing has ended: a while after a removal, after
   * a scan commits, and at startup. Takes write authority
   * only when removed rows exist, so a catalog without removals pays one
   * read. Never throws; after a failure, which is logged, or a `stop`, the next
   * trigger goes on from where it stopped, as nothing waits on it.
   */
  async purge(
    log: Pick<ScheduleLog, "warn">,
    stop?: AbortSignal,
  ): Promise<void> {
    try {
      const waiting = await this.#db
        .selectFrom("media_items")
        .select("id")
        .where("removed_at", "is not", null)
        .union(
          this.#db
            .selectFrom("media_roots")
            .select("id")
            .where("removed_at", "is not", null),
        )
        .limit(1)
        .executeTakeFirst();
      if (waiting === undefined) return;
      await purgeRemovedMedia(this.#db, () => this.#schedules.now(), stop);
    } catch (err) {
      log.warn({ err }, "Purging removed media failed");
    }
  }

  /**
   * Frees a path that a removed root still holds, so a new root can take it:
   * purges first, then reports whether the old root is gone or until when an
   * airing entry holds one of its items. Throws when write authority stays
   * busy, because the caller is waiting on the answer.
   */
  async reclaimRemovedPath(pathKey: string): Promise<RemovedPathReclaim> {
    const removedRoot = () =>
      this.#db
        .selectFrom("media_roots")
        .select("id")
        .where("path_key", "=", pathKey)
        .where("removed_at", "is not", null)
        .executeTakeFirst();
    if ((await removedRoot()) === undefined) return { kind: "not_removed" };

    await purgeRemovedMedia(this.#db, () => this.#schedules.now());
    const root = await removedRoot();
    if (root === undefined) return { kind: "reclaimed" };
    const { airingUntil } = await this.#db
      .with("held", (cte) =>
        cte
          .selectFrom("media_items")
          .select("id")
          .where("media_root_id", "=", root.id),
      )
      .selectFrom("schedule_entries")
      .select((eb) => eb.fn.max("ends_at").as("airingUntil"))
      .where((eb) => {
        const held = eb.selectFrom("held").select("held.id");
        return eb.or([
          eb("media_item_id", "in", held),
          eb(
            "id",
            "in",
            eb
              .selectFrom("schedule_break_clips as clips")
              .select("clips.schedule_entry_id")
              .where("clips.media_item_id", "in", held),
          ),
        ]);
      })
      .executeTakeFirstOrThrow();
    return {
      kind: "removal_pending",
      airingUntil: airingUntil ?? this.#schedules.now(),
    };
  }

  /**
   * Removes the request's target, or returns the first refusal having written
   * nothing. Runs at the input change's effective time, so the impact, the
   * removal times, and regeneration all agree on what is airing. Once it has
   * committed the removal stands, whatever becomes of the purge after it. With
   * `interrupt`, each channel airing removed media is rebuilt from now
   * instead of finishing, and `onInterrupted` is told as each one's rebuild
   * commits, because its worker is the caller's to stop.
   * The purge of an earlier removal does not start while it runs, nor go on
   * beyond its current transaction.
   */
  async remove(
    request: CatalogRemovalRequest,
    log: ScheduleLog,
    onInterrupted?: (channelId: string) => void,
  ): Promise<CatalogRemovalOutcome> {
    this.#holdPurge();
    this.#removing += 1;
    try {
      const outcome = await this.#removeAsInputChange(
        request,
        log,
        onInterrupted,
      );
      if (outcome.kind === "removed") {
        void this.#collections.request();
        this.#breakScans.stopRemoved(request.target);
      }
      return outcome;
    } finally {
      this.#removing -= 1;
      this.#purgeLater(log);
    }
  }

  /**
   * Checks and writes a removal in one transaction, and regenerates its channels
   * in it or right after.
   */
  #removeAsInputChange(
    request: CatalogRemovalRequest,
    log: ScheduleLog,
    onInterrupted?: (channelId: string) => void,
  ): Promise<CatalogRemovalOutcome> {
    return this.#schedules.applyInputChange<CatalogRemovalOutcome>(
      log,
      "media_removed",
      async (trx, effectiveNow) => {
        const checked = checkRemoval(
          await readRemovalImpact(
            trx,
            request.target,
            effectiveNow,
            this.#isScanning,
          ),
          request,
        );
        if (checked.kind !== "impact") {
          return { value: checked, affectedChannelIds: [] };
        }

        const { impact } = checked;
        const removal = toRemoval(impact, request.airing);
        await removeFromCatalog(trx, request.target, effectiveNow);
        return {
          value: { kind: "removed", removal },
          affectedChannelIds: impact.affectedChannelIds,
          interruptedChannelIds: removal.interruptedChannelIds,
        };
      },
      { onInterrupted },
    );
  }
}

// Passes the impact on, or refuses: the impact read's own refusal first,
// then a removal that would take enabled channels off the air without the
// request's consent.
function checkRemoval(
  read: ImpactRead,
  request: CatalogRemovalRequest,
): ImpactRead | CatalogRemovalRefusal {
  if (read.kind !== "impact") return read;
  if (
    !request.allowUnschedulable &&
    read.impact.channelsLeftUnschedulable.length > 0
  ) {
    return { kind: "channels_left_unschedulable", impact: read.impact };
  }
  return read;
}

// Reports what the removal does to each channel airing removed media: it
// either finishes its program or, by the user's choice, is interrupted.
function toRemoval(
  impact: CatalogRemovalImpact,
  airing: CatalogRemovalRequest["airing"],
): CatalogRemoval {
  const interrupt = airing === "interrupt";
  return {
    removedItemCount: impact.itemCount,
    finishing: interrupt
      ? []
      : impact.airing.map(({ channelId, endsAt }) => ({ channelId, endsAt })),
    interruptedChannelIds: interrupt
      ? impact.airing.map(({ channelId }) => channelId)
      : [],
    affectedChannelIds: impact.affectedChannelIds,
  };
}
