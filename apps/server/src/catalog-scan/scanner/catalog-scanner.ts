import { randomUUID } from "node:crypto";
import { setMaxListeners } from "node:events";

import {
  discoverMediaFiles,
  MediaDiscoveryError,
  MediaProbeError,
  type DiscoveredMediaFile,
  type DiscoverMediaFilesOptions,
  type MediaProber,
  type MediaProbeResult,
  type StoredDetection,
  type TmdbClient,
} from "@krazitv/media";
import type { FastifyBaseLogger } from "fastify";

import type { BreakScanService } from "../../break-scan/break-scan-service.js";
import type { CatalogRemovalService } from "../../catalog-removal/catalog-removal-service.js";
import type { MetadataMatchRepository } from "../../content-metadata/persistence/metadata-match-repository.js";
import type { TmdbKeyService } from "../../content-metadata/tmdb-key/tmdb-key-service.js";
import type { MetadataRefreshService } from "../../content-metadata/refresh/metadata-refresh-service.js";
import type { MediaRoot } from "../../media-roots/contracts.js";
import type { CollectionMaintenance } from "../../media-collections/maintenance/collection-maintenance.js";
import type { MediaRootRepository } from "../../media-roots/media-root-repository.js";
import type { QuickLookService } from "../../quick-look/quick-look-service.js";
import type { ScheduleService } from "../../schedules/schedule-service.js";
import {
  createCatalogCandidate,
  pathHintsBelow,
  validateCatalogCandidate,
  type ProbeOutcome,
} from "./catalog-candidate.js";
import {
  countLookups,
  enrichCandidates,
} from "../enrichment/enrich-candidates.js";
import type { FindNewFilesOptions } from "../new-files/find-new-files.js";
import { ProbeSaver } from "../progress/probe-saver.js";
import type { SavedProbeRepository } from "../progress/saved-probe-repository.js";
import type { CatalogScanWriter } from "../writer/catalog-scan-writer.js";
import type {
  RetryItem,
  RetryScope,
} from "../../content-metadata/contracts.js";
import { admitRoot } from "../root-admission.js";
import type {
  EveryRootRetryStart,
  NewFilesResult,
  RetryStart,
  ScanStart,
  ScanStatus,
  ScanSummary,
} from "../contracts.js";
import {
  failed,
  finishJob,
  isCancellable,
  isRunning,
  newScanStatus,
  rootRejected,
  snapshot,
  type ScanJob,
  type ScanOutcome,
} from "./scan-job.js";

interface CatalogScannerOptions {
  /** `list` serves a lookup retry of every root. */
  roots: Pick<MediaRootRepository, "findById" | "list">;
  /** Must be the process-wide concurrency-limited prober. */
  prober: MediaProber;
  /** Finds what a new-files scan probes, with this scanner's listing and clock. */
  findNewFiles: (
    root: MediaRoot,
    options: Omit<FindNewFilesOptions, "db">,
  ) => Promise<NewFilesResult>;
  /** What earlier scans of a root detected, by path key; read once per scan. */
  findStoredDetections: (
    rootId: string,
  ) => Promise<ReadonlyMap<string, StoredDetection>>;
  /** Where probing saves its progress, and what a stopped scan left there. */
  savedProbes: Pick<SavedProbeRepository, "find" | "save">;
  writer: Pick<CatalogScanWriter, "commit" | "commitRetry">;
  /** Runs after every completed commit, because a scan may make a channel schedulable. */
  schedules: Pick<ScheduleService, "ensureAllEnabled">;
  /** Purges removed media after every completed commit, before the schedule pass. */
  removals: Pick<CatalogRemovalService, "purge">;
  /**
   * Checked once every job ends, so the TMDB refresh reaches a root it
   * skipped while the job held it without waiting for its next hourly pass.
   */
  metadataRefresh: Pick<MetadataRefreshService, "checkNow">;
  /** Told when a scan completes, so files it cataloged stop reading as waiting. */
  quickLook: Pick<QuickLookService, "forget">;
  /**
   * Told as every job ends, because looking for breaks waits for scans, and
   * asked how many of a scan's files it will look through.
   */
  breakScans: Pick<BreakScanService, "lookAgain" | "countScanned">;
  /**
   * Asked for a pass as every job ends, since a scan or lookup retry may
   * change the catalog and facts automatic collections match on. A job that
   * reached its commit turns terminal only once that pass has ended.
   */
  collections: Pick<CollectionMaintenance, "request">;
  /** Where enrichment reads the owner's key, what to skip, and a retry's items. */
  metadata: {
    tmdbKeys: Pick<TmdbKeyService, "readKey">;
    metadataMatches: Pick<
      MetadataMatchRepository,
      "findSkippedPathKeys" | "findRetryItems"
    >;
    /** Must be the process's one TMDB client, whose queue every lookup shares. */
    tmdb: TmdbClient;
  };
  /** The process logger; a job outlives the request that started it. */
  log: Pick<FastifyBaseLogger, "info" | "warn" | "error">;
  discover?: (
    rootPath: string,
    options?: DiscoverMediaFilesOptions,
  ) => Promise<DiscoveredMediaFile[]>;
  now?: () => number;
}

/**
 * Runs each root's scan as a background scan job: discover -> probe ->
 * candidate -> enrich -> validate -> commit -> schedule pass. A new-files scan
 * runs the same stages over only the new and changed files. A lookup retry is
 * a job of the same root that runs only enrich -> commit. Discovery,
 * probing, and TMDB lookups never touch the catalog; only the writer does,
 * once, after every probe and lookup has settled. Probing saves its results
 * apart from the catalog, so the next scan of a stopped one resumes. Holds at
 * most one running job per root, and each root's latest terminal job until
 * that root's next scan.
 */
export class CatalogScanner {
  readonly #roots: CatalogScannerOptions["roots"];
  readonly #prober: MediaProber;
  readonly #findNewFiles: CatalogScannerOptions["findNewFiles"];
  readonly #findStoredDetections: CatalogScannerOptions["findStoredDetections"];
  readonly #savedProbes: CatalogScannerOptions["savedProbes"];
  readonly #writer: CatalogScannerOptions["writer"];
  readonly #schedules: CatalogScannerOptions["schedules"];
  readonly #removals: CatalogScannerOptions["removals"];
  readonly #metadataRefresh: CatalogScannerOptions["metadataRefresh"];
  readonly #quickLook: CatalogScannerOptions["quickLook"];
  readonly #breakScans: CatalogScannerOptions["breakScans"];
  readonly #collections: CatalogScannerOptions["collections"];
  readonly #metadata: CatalogScannerOptions["metadata"];
  readonly #log: CatalogScannerOptions["log"];
  readonly #discover: NonNullable<CatalogScannerOptions["discover"]>;
  readonly #now: () => number;
  // Process-local, matching the single-process MVP; the final transaction stays the correctness boundary.
  readonly #jobs = new Map<string, ScanJob>();
  #closing = false;

  // Discovery and the clock are injectable so tests control traversal and timestamps.
  constructor(options: CatalogScannerOptions) {
    this.#roots = options.roots;
    this.#prober = options.prober;
    this.#findNewFiles = options.findNewFiles;
    this.#findStoredDetections = options.findStoredDetections;
    this.#savedProbes = options.savedProbes;
    this.#writer = options.writer;
    this.#schedules = options.schedules;
    this.#removals = options.removals;
    this.#metadataRefresh = options.metadataRefresh;
    this.#quickLook = options.quickLook;
    this.#breakScans = options.breakScans;
    this.#collections = options.collections;
    this.#metadata = options.metadata;
    this.#log = options.log;
    this.#discover = options.discover ?? discoverMediaFiles;
    this.#now = options.now ?? Date.now;
  }

  /**
   * Starts a scan job for one root, over every file or only the new and
   * changed ones, and returns its first status without waiting for it.
   * Refuses disabled or unknown roots, a root with a running job, and every
   * root once shutdown has begun.
   */
  async start(
    rootId: string,
    kind: Exclude<ScanStatus["kind"], "retry"> = "scan",
  ): Promise<ScanStart> {
    const admission = this.#refuseScan(
      rootId,
      await this.#roots.findById(rootId),
    );
    if (admission.kind !== "admitted") {
      return admission;
    }
    const { root } = admission;
    return this.#register(root, kind, (job) =>
      kind === "scan"
        ? this.#executeScan(job, root)
        : this.#executeNewFilesScan(job, root),
    );
  }

  /**
   * Starts a retry job that looks up the scope's cataloged items again, with
   * no discovery or probing, and returns its first status without waiting.
   * Refuses what `start` refuses, plus an unknown scope item and a server
   * with no TMDB key. The items and their decisions are read before the
   * checks, since the commit revalidates each one anyway.
   */
  async retry(scope: RetryScope): Promise<RetryStart> {
    const target = await this.#metadata.metadataMatches.findRetryItems(scope);
    if (target === undefined) return { kind: "item_not_found" };
    const found = await this.#roots.findById(target.rootId);
    const apiKey = await this.#metadata.tmdbKeys.readKey();
    const admission = this.#refuseScan(target.rootId, found);
    if (admission.kind !== "admitted") return admission;
    if (apiKey === undefined) return { kind: "tmdb_key_missing" };
    const { root } = admission;
    return this.#register(root, "retry", (job) =>
      this.#executeRetry(job, root, target.items, apiKey),
    );
  }

  /**
   * Starts a lookup retry of the outstanding items on every enabled root
   * that has any, without waiting for them, and counts what the started jobs
   * look up. A root with a running job is skipped and counted as busy: a
   * scan reads the key only once it reaches enrichment, so one that has not
   * yet uses the key on its own. Refuses only for the whole server, with no
   * TMDB key or once shutdown has begun.
   */
  async retryEveryRoot(): Promise<EveryRootRetryStart> {
    const apiKey = await this.#metadata.tmdbKeys.readKey();
    const roots = await this.#roots.list();
    if (this.#closing) return { kind: "shutting_down" };
    if (apiKey === undefined) return { kind: "tmdb_key_missing" };
    let lookupCount = 0;
    let busyRootCount = 0;
    for (const found of roots) {
      // Admission is decided before the read, so a disabled or busy root
      // costs none.
      let admission = this.#refuseScan(found.id, found);
      let items: readonly RetryItem[] = [];
      if (admission.kind === "admitted") {
        const target = await this.#metadata.metadataMatches.findRetryItems({
          scope: "outstanding",
          mediaRootId: found.id,
        });
        items = target?.items ?? [];
        // Checked again after the read's await, as `retry` checks, so a
        // shutdown or a scan started meanwhile wins; jobs already started
        // here are cancelled by the shutdown that refuses the rest.
        admission = this.#refuseScan(found.id, found);
      }
      if (admission.kind === "shutting_down") return admission;
      if (admission.kind === "scan_in_progress") busyRootCount += 1;
      if (admission.kind !== "admitted" || items.length === 0) continue;
      const { status } = this.#register(found, "retry", (job) =>
        this.#executeRetry(job, found, items, apiKey),
      );
      // Enrichment sets the job's lookup count before its first await, so
      // the first status already holds it.
      lookupCount += status.lookupCount;
    }
    return { kind: "started", lookupCount, busyRootCount };
  }

  /** Reads the root's running or latest terminal job from memory only. */
  status(rootId: string): ScanStatus | undefined {
    const job = this.#jobs.get(rootId);
    return job && snapshot(job.status);
  }

  /**
   * Reports whether the root has a job that has not finished, for actions
   * such as catalog removal that must not race that job's commit.
   */
  isScanning(rootId: string): boolean {
    const job = this.#jobs.get(rootId);
    return job !== undefined && isRunning(job.status);
  }

  /**
   * Reports whether any root is being scanned, for work that would compete
   * with a scan for the drives and processor. A lookup retry reads no files,
   * so it does not count.
   */
  isAnyRootScanning(): boolean {
    return [...this.#jobs.values()].some(
      ({ status }) => isRunning(status) && status.kind !== "retry",
    );
  }

  /**
   * Requests cancellation of the root's job and returns its status. Only a
   * discovering, probing, or enriching job is cancelled; a committing job
   * finishes.
   */
  cancel(rootId: string): ScanStatus | undefined {
    const job = this.#jobs.get(rootId);
    if (job === undefined) return undefined;
    if (isCancellable(job.status)) {
      job.status.cancelRequested = true;
      job.controller.abort();
    }
    return snapshot(job.status);
  }

  /**
   * Cancels every running job and waits until each has settled, which includes
   * every ffprobe child closing and every started TMDB lookup settling, so the
   * database can be closed safely afterwards.
   */
  async shutdown(): Promise<void> {
    this.#closing = true;
    const running = [...this.#jobs.values()].filter((job) =>
      isRunning(job.status),
    );
    for (const job of running) {
      this.cancel(job.status.rootId);
    }
    await Promise.all(running.map((job) => job.done));
  }

  /**
   * Returns the first reason this scan may not start, or the admitted root.
   * Runs after the root lookup's await, so a shutdown that began meanwhile
   * still wins, and synchronously before registration.
   */
  #refuseScan(
    rootId: string,
    found: MediaRoot | undefined,
  ):
    | { kind: "admitted"; root: MediaRoot }
    | Exclude<ScanStart, { kind: "started" }> {
    if (this.#closing) return { kind: "shutting_down" };
    const admission = admitRoot(found);
    if (admission.kind !== "admitted") return admission;
    if (this.isScanning(rootId)) return { kind: "scan_in_progress" };
    return admission;
  }

  /**
   * Registers a job for an admitted root and starts running it. Callers
   * reach this synchronously after their last check, so two requests can
   * never both pass the one-job-per-root rule.
   */
  #register(
    root: MediaRoot,
    kind: ScanStatus["kind"],
    execute: (job: ScanJob) => Promise<ScanOutcome>,
  ): { kind: "started"; status: ScanStatus } {
    const job: ScanJob = {
      status: newScanStatus(randomUUID(), root.id, kind, this.#now()),
      controller: new AbortController(),
      done: Promise.resolve(),
    };
    this.#jobs.set(root.id, job);
    job.done = this.#run(job, execute);
    return { kind: "started", status: snapshot(job.status) };
  }

  /**
   * Runs one job to its terminal phase. Every unexpected error becomes
   * `scan_failed`, so the promise shutdown awaits always resolves. Every job
   * asks collection maintenance for a pass over what it may have committed.
   * Once the job is terminal its root is free, so the TMDB refresh is asked
   * to check, and files waiting to be checked for breaks may start. A
   * completed scan of either kind also clears the root's waiting files; a
   * lookup retry lists nothing, so it leaves them.
   */
  async #run(
    job: ScanJob,
    execute: (job: ScanJob) => Promise<ScanOutcome>,
  ): Promise<void> {
    let outcome: ScanOutcome;
    try {
      outcome = await execute(job);
    } catch (error) {
      this.#log.error(
        { err: error, rootId: job.status.rootId, scanId: job.status.id },
        "Catalog scan failed unexpectedly",
      );
      outcome = {
        phase: "failed",
        error: {
          code: "scan_failed",
          message: "The scan failed unexpectedly; see the server log",
        },
      };
    }
    const pass = this.#collections.request();
    // A job that reached its commit stays committing until its pass ends, as
    // it does for its schedule pass, so whoever sees it end reads automatic
    // collections and metadata orders that match what it committed. One that
    // ended earlier committed nothing and ends at once. The request never
    // rejects and settles at once after maintenance shuts down.
    if (job.status.phase === "committing") await pass;
    if (outcome.phase === "completed" && job.status.kind !== "retry") {
      outcome.summary.breakCheckCount = await this.#countBreakChecks(
        outcome.summary,
      );
    }
    finishJob(job.status, outcome, this.#now());
    if (outcome.phase === "completed" && job.status.kind !== "retry") {
      this.#quickLook.forget(job.status.rootId);
    }
    this.#metadataRefresh.checkNow();
    this.#breakScans.lookAgain();
  }

  /**
   * Counts the scan's files that will be looked through for breaks. A failure
   * is only logged, since the scan has committed and its results must show.
   */
  async #countBreakChecks({
    rootId,
    completedAt,
  }: ScanSummary): Promise<number> {
    try {
      return await this.#breakScans.countScanned({
        mediaRootId: rootId,
        scannedAt: completedAt,
      });
    } catch (err) {
      this.#log.warn(
        { err, rootId },
        "Could not count the files to check for breaks",
      );
      return 0;
    }
  }

  // Lists every file, counting them as they are found, and catalogs them all.
  async #executeScan(job: ScanJob, root: MediaRoot): Promise<ScanOutcome> {
    const { status } = job;
    const { signal } = job.controller;

    let files: DiscoveredMediaFile[];
    try {
      files = await this.#discover(root.path, {
        signal,
        onDiscovered: (count) => {
          status.discoveredCount = count;
        },
      });
    } catch (error) {
      if (signal.aborted) {
        return { phase: "cancelled" };
      }
      if (error instanceof MediaDiscoveryError) {
        return failed("media_root_unavailable", error.message);
      }
      throw error;
    }
    return this.#catalogFiles(job, root, files);
  }

  /**
   * Catalogs only the root's new and changed files. The listing is still
   * complete, so files that are gone become missing as in a full scan, but a
   * root that says nothing reliable fails the job before anything is written.
   */
  async #executeNewFilesScan(
    job: ScanJob,
    root: MediaRoot,
  ): Promise<ScanOutcome> {
    const { signal } = job.controller;
    let found: NewFilesResult;
    try {
      found = await this.#findNewFiles(root, {
        signal,
        now: this.#now,
        discover: this.#discover,
      });
    } catch (error) {
      if (signal.aborted) return { phase: "cancelled" };
      throw error;
    }
    if (found.kind === "unavailable") {
      return failed("media_root_unavailable", found.message);
    }
    job.status.recentCount = found.recentCount;
    return this.#catalogFiles(
      job,
      root,
      [...found.newFiles, ...found.changedFiles],
      found.seenPathKeys,
    );
  }

  /**
   * Runs every stage after a scan's file list is known, recording progress;
   * each stage before the commit observes the job's signal. `seenPathKeys`
   * names the files a new-files scan listed but leaves alone; a full scan
   * leaves none and passes nothing.
   */
  async #catalogFiles(
    job: ScanJob,
    root: MediaRoot,
    files: readonly DiscoveredMediaFile[],
    seenPathKeys?: readonly string[],
  ): Promise<ScanOutcome> {
    const { status } = job;
    const { signal } = job.controller;
    status.discoveredCount = files.length;
    status.phase = "probing";

    const outcomes = await this.#probeAll(
      files,
      await this.#findStoredDetections(root.id),
      await this.#savedProbes.find(root.id),
      job,
    );
    // Re-checked after the await: a cancel can land while this run resumes,
    // when the phase still reads `probing`.
    if (outcomes === undefined || signal.aborted) {
      return { phase: "cancelled" };
    }

    // Outcomes are indexed like `files`, so identity order survives out-of-order probes.
    const candidates = files.map((file, index) =>
      createCatalogCandidate(file, outcomes[index], root.path),
    );
    const metadataMatches = await enrichCandidates({
      items: candidates.map((candidate) => ({
        candidate,
        hints: pathHintsBelow(root.path, candidate.path),
      })),
      // Read after probing, so a key saved during a long probe is used.
      apiKey: await this.#metadata.tmdbKeys.readKey(),
      skipped: await this.#metadata.metadataMatches.findSkippedPathKeys(
        root.id,
        files,
      ),
      tmdb: this.#metadata.tmdb,
      signal,
      now: this.#now,
      status,
    });
    // Re-checked after the await, as after probing.
    if (metadataMatches === undefined || signal.aborted) {
      return { phase: "cancelled" };
    }
    // From here on cancellation is ignored: the commit and schedule pass always finish.
    status.phase = "committing";
    status.currentPath = null;
    status.currentTitle = null;
    candidates.forEach(validateCatalogCandidate);

    const completedAt = this.#now();
    const commit = await this.#writer.commit({
      rootId: root.id,
      scannedAt: completedAt,
      candidates,
      seenPathKeys,
      metadataMatches,
    });
    if (commit.kind !== "committed") return rootRejected(commit);
    // Both log their own failures, so a completed commit is never reported
    // as failed. Purging first keeps the schedule pass from regenerating
    // around rows that are about to go.
    await this.#removals.purge(this.#log);
    await this.#schedules.ensureAllEnabled(this.#log);

    return {
      phase: "completed",
      summary: {
        rootId: root.id,
        startedAt: status.startedAt,
        completedAt,
        discoveredCount: files.length,
        recentCount: status.recentCount,
        probedCount: files.length - status.probeFailedCount,
        probeFailedCount: status.probeFailedCount,
        missingCount: commit.missingCount,
        ...countLookups(metadataMatches),
        // Counted once collection maintenance has given new files to channels.
        breakCheckCount: 0,
      },
    };
  }

  /**
   * Looks up a retry's items again and commits the answers. An item whose
   * path hints mark it an extra is left out, so a retry never changes an
   * extra. Nothing is discovered, probed, or marked missing, and no purge or
   * schedule pass follows, since only metadata changes and schedules never
   * read it.
   */
  async #executeRetry(
    job: ScanJob,
    root: MediaRoot,
    items: readonly RetryItem[],
    apiKey: string,
  ): Promise<ScanOutcome> {
    const { status } = job;
    const { signal } = job.controller;
    const byPathKey = new Map(items.map((item) => [item.pathKey, item]));
    const records = await enrichCandidates({
      items: items.flatMap((item) => {
        const hints = pathHintsBelow(root.path, item.path);
        if (hints === undefined || hints.extra) return [];
        const { pathKey, durationMs } = item;
        return [
          { candidate: { pathKey, status: "available", durationMs }, hints },
        ];
      }),
      apiKey,
      skipped: new Set(),
      tmdb: this.#metadata.tmdb,
      signal,
      now: this.#now,
      status,
    });
    // Re-checked after the await, as in a scan.
    if (records === undefined || signal.aborted) {
      return { phase: "cancelled" };
    }
    status.phase = "committing";
    status.currentTitle = null;

    const commit = await this.#writer.commitRetry(
      root.id,
      records.flatMap((record) => {
        const item = byPathKey.get(record.pathKey);
        return item === undefined
          ? []
          : [{ id: item.id, record, read: item.read }];
      }),
    );
    if (commit.kind !== "committed") return rootRejected(commit);
    return {
      phase: "completed",
      summary: {
        rootId: root.id,
        startedAt: status.startedAt,
        completedAt: this.#now(),
        discoveredCount: 0,
        recentCount: 0,
        probedCount: 0,
        probeFailedCount: 0,
        missingCount: 0,
        ...countLookups(records),
        breakCheckCount: 0,
      },
    };
  }

  /**
   * Probes every file through the shared limit, counting each settled probe.
   * New results are saved as they settle, so a later scan can resume this
   * one. Item-level probe failures are staged; cancellation returns undefined
   * and an unexpected error is rethrown, both only after every started probe
   * has settled, its child has closed, and every result is saved.
   */
  async #probeAll(
    files: readonly DiscoveredMediaFile[],
    storedDetections: ReadonlyMap<string, StoredDetection>,
    savedResults: ReadonlyMap<string, MediaProbeResult>,
    { status, controller }: ScanJob,
  ): Promise<ProbeOutcome[] | undefined> {
    const { signal } = controller;
    const stop = new AbortController();
    // Every queued or running probe listens on this one signal by design, so
    // Node's default 10-listener leak warning would fire on any real media root.
    setMaxListeners(0, stop.signal);
    const onAbort = () => stop.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) stop.abort();

    const { rootId } = status;
    const saver = new ProbeSaver(
      (probes) => this.#savedProbes.save(rootId, probes),
      (error) =>
        this.#log.warn(
          { err: error, rootId, scanId: status.id },
          "Could not save scan progress; the scan continues",
        ),
    );
    let fatal: { error: unknown } | undefined;
    const outcomes = await Promise.all(
      files.map(async (file): Promise<ProbeOutcome | undefined> => {
        try {
          const savedResult = savedResults.get(file.pathKey);
          const result = await this.#prober.probe(file.path, {
            signal: stop.signal,
            storedDetection: storedDetections.get(file.pathKey),
            savedResult,
          });
          // A reused result is saved already. One without the file's state
          // could never be matched to the file again.
          if (result !== savedResult && result.fileSize !== null) {
            saver.add({ pathKey: file.pathKey, result });
          }
          status.settledCount += 1;
          status.currentPath = file.path;
          return { kind: "probed", probedAt: this.#now(), result };
        } catch (error) {
          if (error instanceof MediaProbeError && !stop.signal.aborted) {
            status.settledCount += 1;
            status.probeFailedCount += 1;
            status.currentPath = file.path;
            return { kind: "failed", probedAt: this.#now(), error };
          }
          if (!stop.signal.aborted) {
            fatal = { error };
            stop.abort();
          }
          return undefined;
        }
      }),
    );
    signal.removeEventListener("abort", onAbort);
    await saver.flush();

    if (fatal !== undefined) {
      throw fatal.error;
    }
    if (signal.aborted) {
      return undefined;
    }
    return outcomes as ProbeOutcome[];
  }
}
