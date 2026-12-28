import type { ScheduledTask, TimerScheduler } from "@krazitv/signal";
import type { FastifyBaseLogger } from "fastify";
import type { Kysely } from "kysely";

import type { NewFilesResult } from "../catalog-scan/contracts.js";
import {
  fromSqliteBoolean,
  toSqliteBoolean,
} from "../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import type { MediaRoot } from "../media-roots/contracts.js";
import type { MediaRootRepository } from "../media-roots/media-root-repository.js";
import type { QuickLookReport, WaitingFiles } from "./contracts.js";

const MINUTE_MS = 60 * 1_000;
/** Leaves startup's own work alone before the first pass reads every drive. */
const FIRST_LOOK_DELAY_MS = 5 * MINUTE_MS;
const LOOK_INTERVAL_MS = 24 * 60 * MINUTE_MS;
/** Generous for a big library on a slow network drive; only a dead one takes longer. */
const ROOT_TIME_LIMIT_MS = 10 * MINUTE_MS;
/**
 * Scans and looks may make three file calls at once together, and each
 * unfinished look can hold one for as long as its drive is dead. Two leaves
 * scans one.
 */
const MAX_UNFINISHED_LOOKS = 2;

interface QuickLookOptions {
  db: Kysely<DatabaseSchema>;
  roots: Pick<MediaRootRepository, "list">;
  /** The comparison a new-files scan runs, so both agree on what is new. */
  findNewFiles: (
    root: MediaRoot,
    options: { signal: AbortSignal; now: () => number; oneCallAtATime: true },
  ) => Promise<NewFilesResult>;
  /** Whether a root has a running scan or retry job, which a look never races. */
  isScanning: (rootId: string) => boolean;
  timers: TimerScheduler;
  now: () => number;
  log: Pick<FastifyBaseLogger, "info" | "error">;
}

/**
 * The files a look found on one root. Kept by path key, not counted, so one
 * the owner deletes later stops counting at once.
 */
interface FoundFiles {
  newPathKeys: readonly string[];
  changedPathKeys: readonly string[];
  lookedAt: number;
}

/** How a look at one root ended; `reason` is for the log, never the owner. */
type RootLook =
  { kind: "looked"; found: FoundFiles } | { kind: "skipped"; reason: string };

/**
 * Notices new and changed files without being asked: a pass 5 minutes after
 * the server listens, a day after each pass, and as soon as the owner turns
 * the daily look on. Results live only in memory, and nothing is probed or
 * written to the catalog. At most one pass runs at a time.
 */
export class QuickLookService {
  readonly #options: QuickLookOptions;
  readonly #waiting = new Map<string, FoundFiles>();
  /** Roots scanned since their look began, whose answer is out of date. */
  readonly #scannedSince = new Set<string>();
  /**
   * Each root's look that has not settled, including those given up on, whose
   * drive may never answer. Every one holds at most one file thread.
   */
  readonly #unfinished = new Map<string, Promise<NewFilesResult>>();
  #enabled = false;
  #closing = false;
  #next: ScheduledTask | undefined;
  /** Stops the running pass; undefined while none runs. */
  #running: AbortController | undefined;
  /** Settles once every pass so far has; never rejects. */
  #settled: Promise<void> = Promise.resolve();

  // Every collaborator is injected so tests drive time and the file system.
  constructor(options: QuickLookOptions) {
    this.#options = options;
  }

  /** Reads the stored setting; run before the first request is answered. */
  async load(): Promise<void> {
    const row = await this.#options.db
      .selectFrom("server_settings")
      .select("daily_look")
      .executeTakeFirstOrThrow();
    this.#enabled = fromSqliteBoolean(row.daily_look);
  }

  /** Schedules the first pass, unless the owner turned the daily look off. */
  start(): void {
    if (this.#enabled) this.#schedule(FIRST_LOOK_DELAY_MS);
  }

  /**
   * Stores the setting. On starts a pass without waiting for it; off stops
   * the running pass and forgets every result, so nothing found earlier shows.
   */
  async save(enabled: boolean): Promise<void> {
    await this.#options.db
      .updateTable("server_settings")
      .set({ daily_look: toSqliteBoolean(enabled) })
      .execute();
    this.#enabled = enabled;
    if (enabled) {
      this.#startPass();
      return;
    }
    this.#stopPass();
    this.#waiting.clear();
  }

  /** Describes the setting for the owner. */
  report(): QuickLookReport {
    return { enabled: this.#enabled, looking: this.#running !== undefined };
  }

  /**
   * What waits on each root; one is absent until a look or a completed scan
   * has answered for it, and again once the look is turned off. Deleted files
   * are left out here rather than when the owner deletes them, so one deleted
   * while a look runs is left out too.
   */
  async waitingFiles(): Promise<ReadonlyMap<string, WaitingFiles>> {
    const rootIds = [...this.#waiting.keys()];
    const rows =
      rootIds.length === 0
        ? []
        : await this.#options.db
            .selectFrom("deleted_media_files")
            .select(["media_root_id", "path_key"])
            .where("media_root_id", "in", rootIds)
            .execute();
    const deleted = new Map(rootIds.map((id) => [id, new Set<string>()]));
    for (const row of rows) deleted.get(row.media_root_id)?.add(row.path_key);
    // Read again after the wait, so a scan that completed during it counts.
    return new Map(
      [...this.#waiting].map(([rootId, found]) => {
        const count = (pathKeys: readonly string[]) =>
          pathKeys.filter((key) => !deleted.get(rootId)?.has(key)).length;
        return [
          rootId,
          {
            newCount: count(found.newPathKeys),
            changedCount: count(found.changedPathKeys),
            lookedAt: found.lookedAt,
          },
        ];
      }),
    );
  }

  /**
   * Forgets a root's files because a completed scan has cataloged them. It
   * then has none waiting, which is said even while the look is off: an absent
   * root is one nobody has answered for, and the web app tells the two apart.
   * A look already under way read the root before that, so its answer is
   * dropped too.
   */
  forget(rootId: string): void {
    this.#waiting.set(rootId, {
      newPathKeys: [],
      changedPathKeys: [],
      lookedAt: this.#options.now(),
    });
    this.#scannedSince.add(rootId);
  }

  /** Stops the timer and the running pass and waits for it, so the database can close. */
  async shutdown(): Promise<void> {
    this.#closing = true;
    this.#stopPass();
    await this.#settled;
  }

  /** Replaces any pass already scheduled, so there is never more than one. */
  #schedule(delayMs: number): void {
    this.#next?.cancel();
    this.#next = this.#options.timers.setTimeout(
      () => this.#startPass(),
      delayMs,
    );
  }

  /**
   * Starts a pass unless one runs, and schedules the next a day after it ends.
   * It waits for a stopped pass to settle first, so an off and on in quick
   * succession never runs two.
   */
  #startPass(): void {
    if (this.#closing || this.#running !== undefined) return;
    this.#next?.cancel();
    const pass = new AbortController();
    this.#running = pass;
    this.#settled = this.#settled
      .then(() => this.#lookAtEveryRoot(pass.signal))
      .catch((err: unknown) => {
        this.#options.log.error({ err }, "Quick look failed");
      })
      .then(() => {
        if (pass.signal.aborted) return;
        this.#running = undefined;
        this.#schedule(LOOK_INTERVAL_MS);
      });
  }

  /** Cancels the scheduled pass and the running one, which then stores nothing more. */
  #stopPass(): void {
    this.#next?.cancel();
    this.#running?.abort();
    this.#running = undefined;
  }

  /** Looks at one root after another, so a pass never works two drives at once. */
  async #lookAtEveryRoot(stop: AbortSignal): Promise<void> {
    const { roots, log } = this.#options;
    await this.#waitForEarlierLooks(stop);
    const totals = { looked: 0, skipped: 0, newCount: 0, changedCount: 0 };
    for (const root of await roots.list()) {
      const look = await this.#lookAt(root, stop);
      // Off or shutdown began during the wait: nothing may be stored or logged.
      if (stop.aborted) return;
      if (look.kind === "skipped") {
        totals.skipped += 1;
        log.info(
          { rootId: root.id, reason: look.reason },
          "Quick look skipped a media root",
        );
        continue;
      }
      this.#waiting.set(root.id, look.found);
      totals.looked += 1;
      totals.newCount += look.found.newPathKeys.length;
      totals.changedCount += look.found.changedPathKeys.length;
    }
    log.info(totals, "Quick look finished");
  }

  /**
   * Gives looks an earlier pass left behind one time limit to settle, so a
   * drive that was only waking up when the owner turned the look off is looked
   * at when it is turned on again, not skipped for a day.
   */
  async #waitForEarlierLooks(stop: AbortSignal): Promise<void> {
    if (this.#unfinished.size === 0) return;
    const limit = this.#startTimeLimit(stop);
    try {
      await unlessAborted(
        Promise.allSettled(this.#unfinished.values()),
        limit.signal,
      );
    } catch {
      // Still unanswered: the pass skips what it must and looks at the rest.
    } finally {
      limit.cancel();
    }
  }

  /** Starts one root's time to answer, which stopping the pass ends early. */
  #startTimeLimit(stop: AbortSignal): {
    signal: AbortSignal;
    cancel: () => void;
  } {
    const limit = new AbortController();
    const timer = this.#options.timers.setTimeout(
      () => limit.abort(),
      ROOT_TIME_LIMIT_MS,
    );
    return {
      signal: AbortSignal.any([stop, limit.signal]),
      cancel: () => timer.cancel(),
    };
  }

  /**
   * Looks at one root, or says why it says nothing now. One root's failure
   * never ends the pass, so the roots after it are still looked at.
   */
  async #lookAt(root: MediaRoot, stop: AbortSignal): Promise<RootLook> {
    const { findNewFiles, isScanning, now, log } = this.#options;
    if (!root.enabled) return skipped("disabled");
    if (root.lastScannedAt === null) return skipped("never scanned");
    if (isScanning(root.id)) return skipped("scan running");
    if (this.#unfinished.has(root.id)) return skipped("still not answering");
    if (this.#unfinished.size >= MAX_UNFINISHED_LOOKS) {
      return skipped("too many other roots not answering");
    }

    this.#scannedSince.delete(root.id);
    const limit = this.#startTimeLimit(stop);
    try {
      const answer = findNewFiles(root, {
        signal: limit.signal,
        now,
        oneCallAtATime: true,
      }).finally(() => this.#unfinished.delete(root.id));
      this.#unfinished.set(root.id, answer);
      const result = await unlessAborted(answer, limit.signal);
      if (result.kind === "unavailable") return skipped(result.message);
      // Checked after the wait: a scan that started or finished during it
      // knows more than this look does.
      if (isScanning(root.id) || this.#scannedSince.has(root.id)) {
        return skipped("scanned during the look");
      }
      return {
        kind: "looked",
        found: {
          newPathKeys: result.newFiles.map(({ pathKey }) => pathKey),
          changedPathKeys: result.changedFiles.map(({ pathKey }) => pathKey),
          lookedAt: now(),
        },
      };
    } catch (err) {
      if (stop.aborted) return skipped("stopped");
      if (limit.signal.aborted) return skipped("did not answer in time");
      log.error({ err, rootId: root.id }, "Quick look at a media root failed");
      return skipped("failed unexpectedly");
    } finally {
      limit.cancel();
    }
  }
}

/** Names a skip for the log line and the pass's totals. */
function skipped(reason: string): RootLook {
  return { kind: "skipped", reason };
}

/**
 * Settles as `work` does, or rejects once the signal aborts. Listing a dead
 * network drive never settles, so aborting it is not enough to stop waiting.
 */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      const stopWaiting = () => reject(signal.reason as Error);
      // An already aborted signal fires no event.
      if (signal.aborted) stopWaiting();
      signal.addEventListener("abort", stopWaiting, { once: true });
    }),
  ]);
}
