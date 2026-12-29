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
  /** How long after a removal its purge starts; defaults to ten seconds. */
  purgeDelayMs?: number | undefined;
}

// Longer than the eight seconds a channel stream worker has to change programs.
// A big removal can hold one up for most of them, and each purge advances the
// channel's schedule revision, which makes the worker prepare again.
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
  readonly #purgeDelayMs: number;
  #purgeTimer: NodeJS.Timeout | undefined;
  /** The latest purge a removal started, for shutdown to wait on. */
  #purging: Promise<void> = Promise.resolve();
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
    this.#purgeDelayMs = options.purgeDelayMs ?? PURGE_DELAY_MS;
  }

  /**
   * Starts no purge after a removal any more and lets a running one finish, so
   * the database can close afterwards. Startup purges what is left.
   */
  async shutdown(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#purgeTimer);
    await this.#purging;
  }

  /**
   * Purges once every channel the removal held up has changed programs. Another
   * removal starts the wait over, and one purge then does for both.
   */
  #purgeLater(log: ScheduleLog): void {
    clearTimeout(this.#purgeTimer);
    if (this.#closed) return;
    this.#purgeTimer = setTimeout(() => {
      this.#purging = this.purge(log);
    }, this.#purgeDelayMs);
    // Never keeps the process alive: startup purges what is left.
    this.#purgeTimer.unref();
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
   * read. Never throws; a failure is logged and the next trigger goes on from
   * where it stopped, as nothing waits on it.
   */
  async purge(log: Pick<ScheduleLog, "warn">): Promise<void> {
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
      await purgeRemovedMedia(this.#db, () => this.#schedules.now());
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
      .selectFrom("schedule_entries")
      .innerJoin(
        "media_items",
        "media_items.id",
        "schedule_entries.media_item_id",
      )
      .select((eb) => eb.fn.max("schedule_entries.ends_at").as("airingUntil"))
      .where("media_items.media_root_id", "=", root.id)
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
   * instead of finishing; its worker is the caller's to stop after the commit.
   */
  async remove(
    request: CatalogRemovalRequest,
    log: ScheduleLog,
  ): Promise<CatalogRemovalOutcome> {
    const outcome =
      await this.#schedules.applyInputChange<CatalogRemovalOutcome>(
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
      );
    if (outcome.kind === "removed") {
      this.#purgeLater(log);
      void this.#collections.request();
      this.#breakScans.stopRemoved(request.target);
    }
    return outcome;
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
