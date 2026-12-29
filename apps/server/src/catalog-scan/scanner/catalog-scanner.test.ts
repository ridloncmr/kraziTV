import { tmpdir } from "node:os";
import { join } from "node:path";

import { discoverMediaFiles, MediaProbeError } from "@krazitv/media";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CollectionMaintenance } from "../../media-collections/maintenance/collection-maintenance.js";
import { RecordingCollectionMaintenance } from "../../testing/recording-collection-maintenance.js";
import {
  FIXTURE_TIME,
  itemFixture,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { MediaRootRepository } from "../../media-roots/media-root-repository.js";
import { SavedProbeRepository } from "../progress/saved-probe-repository.js";
import { CatalogScanWriter } from "../writer/catalog-scan-writer.js";
import type { BreakScanService } from "../../break-scan/break-scan-service.js";
import type { ScanStatus } from "../contracts.js";
import { CatalogScanner } from "./catalog-scanner.js";
import { ConcurrencyLimitedProber } from "./concurrency-limited-prober.js";
import { isRunning } from "./scan-job.js";
import { ControlledProber } from "../../testing/controlled-prober.js";
import {
  discoveredFiles,
  PROBE_RESULT,
  type Discover,
} from "../../testing/discovery-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { sequentialIds } from "../../testing/record-sources.js";
import { flushMicrotasks } from "../../testing/flush-microtasks.js";
import { recordingLog } from "../../testing/recording-log.js";
import { createBarrier } from "../../testing/test-barrier.js";
import {
  findNewFiles,
  type FindNewFilesOptions,
} from "../new-files/find-new-files.js";
import { SOURCE_FACTS_VERSION } from "../../media-items/persistence/source-fact-columns.js";
import { findStoredDetections } from "../../media-items/persistence/stored-detections.js";
import { withoutTmdbKey } from "../../testing/scan-metadata.js";

const OTHER_ROOT_ID = "root-fixture-002";

afterEach(cleanUpTestEnvironment);
afterEach(() => vi.restoreAllMocks());

function path(name: string): string {
  return `/media/movies/${name}.mkv`;
}

interface SetupOptions {
  /** A fake discovery function, or "real" to walk the actual filesystem. */
  discover?: Discover | "real";
  concurrency?: number;
  /** Replaces the schedule pass that follows a completed commit. */
  ensureAllEnabled?: () => Promise<void>;
  /** Replaces the purge that follows a completed commit. */
  purge?: () => Promise<void>;
  /**
   * Hands the scanner the real collection maintenance, whose every pass
   * waits on this before it begins, instead of the recording double.
   */
  maintenancePass?: () => Promise<void>;
  /** Replaces a new-files scan's own read of each file's state. */
  readState?: FindNewFilesOptions["readState"];
}

// Wires the real writer and repository against a seeded temporary database.
async function setup(options: SetupOptions = {}) {
  const database = await openTestDatabase();
  await database.db
    .insertInto("media_roots")
    .values([
      rootFixture,
      {
        ...rootFixture,
        id: OTHER_ROOT_ID,
        path: "/media/tv",
        path_key: "/media/tv",
      },
    ])
    .execute();
  await database.db.insertInto("media_items").values(itemFixture).execute();

  const prober = new ControlledProber();
  // Each read advances one second, so timestamps reveal the order of clock reads.
  let time = FIXTURE_TIME;
  const discover = vi.fn<Discover>(
    options.discover === "real"
      ? discoverMediaFiles
      : (options.discover ?? (async () => discoveredFiles("a", "b", "c"))),
  );
  const schedules = {
    ensureAllEnabled: vi.fn(options.ensureAllEnabled ?? (async () => {})),
  };
  const removals = { purge: vi.fn(options.purge ?? (async () => {})) };
  const log = recordingLog();
  // Whether the root still read as scanning at each refresh check.
  const refreshChecks: boolean[] = [];
  // Whether any root still read as scanning at each look for breaks.
  const breakLooks: boolean[] = [];
  const countScanned = vi.fn<BreakScanService["countScanned"]>(async () => 0);
  const collections = new RecordingCollectionMaintenance();
  // No automatic collections or metadata orders are seeded, so a real pass
  // never reaches the schedule service.
  const maintenance = new CollectionMaintenance({
    db: database.db,
    schedules: { applyInputChange: vi.fn() },
    log,
    hooks: { beforePass: options.maintenancePass },
  });
  const scanner: CatalogScanner = new CatalogScanner({
    metadata: withoutTmdbKey(),
    roots: new MediaRootRepository(database.db),
    prober: new ConcurrencyLimitedProber(prober, options.concurrency ?? 4),
    findNewFiles: (root, found) =>
      findNewFiles(root, {
        db: database.db,
        ...found,
        readState: options.readState,
      }),
    findStoredDetections: (rootId) => findStoredDetections(database.db, rootId),
    savedProbes: new SavedProbeRepository(database.db),
    writer: new CatalogScanWriter(database.db, {
      createId: sequentialIds("item"),
    }),
    schedules,
    removals,
    breakScans: {
      lookAgain: () => void breakLooks.push(scanner.isAnyRootScanning()),
      countScanned,
    },
    metadataRefresh: {
      checkNow: () =>
        void refreshChecks.push(scanner.isScanning(rootFixture.id)),
    },
    quickLook: { forget: () => {} },
    collections: options.maintenancePass ? maintenance : collections,
    log,
    discover,
    now: () => (time += 1_000),
  });
  return {
    db: database.db,
    scanner,
    prober,
    discover,
    schedules,
    removals,
    log,
    refreshChecks,
    breakLooks,
    countScanned,
    collections,
    maintenance,
  };
}

type Db = Awaited<ReturnType<typeof setup>>["db"];

async function catalogSnapshot(db: Db) {
  return {
    items: await db
      .selectFrom("media_items")
      .selectAll()
      .orderBy("id")
      .execute(),
    roots: await db
      .selectFrom("media_roots")
      .selectAll()
      .orderBy("id")
      .execute(),
  };
}

// Starts a job and fails the test unless the scanner accepted it.
async function start(
  scanner: CatalogScanner,
  rootId = rootFixture.id,
  kind?: "new_files",
) {
  const result = await scanner.start(rootId, kind);
  if (result.kind !== "started") {
    throw new Error(`Scan refused: ${result.kind}`);
  }
  return result.status;
}

// Waits until the root's job is terminal and returns that status.
function finished(
  scanner: CatalogScanner,
  rootId = rootFixture.id,
): Promise<ScanStatus> {
  return vi.waitFor(
    () => {
      const status = scanner.status(rootId);
      if (status === undefined || isRunning(status)) {
        throw new Error(`Scan of ${rootId} is ${status?.phase ?? "absent"}`);
      }
      return status;
    },
    { interval: 1, timeout: 2_000 },
  );
}

describe("CatalogScanner", () => {
  it("probes every discovered file and commits one generation with a summary", async () => {
    const { db, scanner, prober, schedules } = await setup();

    await start(scanner);
    await prober.waitForStarted(3);
    // Completion order differs from identity order on purpose.
    prober.get(path("c")).resolve(PROBE_RESULT);
    prober
      .get(path("a"))
      .reject(
        new MediaProbeError("invalid_json", "ffprobe returned malformed JSON"),
      );
    prober.get(path("b")).resolve({
      ...PROBE_RESULT,
      durationMs: 3_000,
      hasAudio: false,
      audio: null,
    });

    expect(await finished(scanner)).toEqual({
      id: expect.any(String),
      rootId: rootFixture.id,
      kind: "scan",
      phase: "completed",
      startedAt: FIXTURE_TIME + 1_000,
      finishedAt: FIXTURE_TIME + 6_000,
      discoveredCount: 3,
      recentCount: 0,
      settledCount: 3,
      probeFailedCount: 1,
      currentPath: null,
      lookupCount: 0,
      lookedUpCount: 0,
      currentTitle: null,
      cancelRequested: false,
      summary: {
        rootId: rootFixture.id,
        startedAt: FIXTURE_TIME + 1_000,
        completedAt: FIXTURE_TIME + 5_000,
        discoveredCount: 3,
        recentCount: 0,
        probedCount: 2,
        probeFailedCount: 1,
        missingCount: 1,
        matchedCount: 0,
        ambiguousCount: 0,
        unmatchedCount: 0,
        lookupErrorCount: 0,
        breakCheckCount: 0,
      },
      error: null,
    });
    expect(schedules.ensureAllEnabled).toHaveBeenCalledTimes(1);

    const rows = await db
      .selectFrom("media_items")
      .select([
        "id",
        "path",
        "status",
        "duration_ms",
        "probe_error",
        "last_probed_at",
      ])
      .orderBy("id")
      .execute();
    // IDs follow identity order although probes finished c, a, b (probe times +2s, +3s, +4s).
    expect(rows).toEqual([
      {
        id: "item-001",
        path: path("a"),
        status: "probe_failed",
        duration_ms: null,
        probe_error: "invalid_json: ffprobe returned malformed JSON",
        last_probed_at: FIXTURE_TIME + 3_000,
      },
      {
        id: "item-002",
        path: path("b"),
        status: "available",
        duration_ms: 3_000,
        probe_error: null,
        last_probed_at: FIXTURE_TIME + 4_000,
      },
      {
        id: "item-003",
        path: path("c"),
        status: "available",
        duration_ms: 2_000,
        probe_error: null,
        last_probed_at: FIXTURE_TIME + 2_000,
      },
      {
        id: itemFixture.id,
        path: itemFixture.path,
        status: "missing",
        duration_ms: itemFixture.duration_ms,
        probe_error: null,
        last_probed_at: itemFixture.last_probed_at,
      },
    ]);
  });

  it("hands each probe of a rescan what the last scan detected for that file", async () => {
    const { scanner, prober } = await setup();
    const { video, fileSize, fileModifiedAt } = PROBE_RESULT;
    const detected = (fieldOrder: "interlaced" | null) => ({
      ...PROBE_RESULT,
      video: video && {
        ...video,
        fieldOrder,
        fieldOrderSource: fieldOrder && ("detected" as const),
      },
    });

    await start(scanner);
    await prober.waitForStarted(3);
    expect(prober.started.map((probe) => probe.storedDetection)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    prober.get(path("a")).resolve(detected("interlaced"));
    prober.get(path("b")).resolve(detected(null));
    // A failed decode reports no file state.
    prober
      .get(path("c"))
      .resolve({ ...detected(null), fileSize: null, fileModifiedAt: null });
    await finished(scanner);

    await start(scanner);
    await prober.waitForStarted(6);
    const rescan = prober.started.slice(3);
    expect(rescan.map((probe) => probe.storedDetection)).toEqual([
      { fileSize, fileModifiedAt, fieldOrder: "interlaced" },
      { fileSize, fileModifiedAt, fieldOrder: null },
      undefined,
    ]);
    prober.resolveAll(PROBE_RESULT);
    await finished(scanner);
  });

  it("resumes a cancelled scan from its saved probes, then forgets them", async () => {
    const { db, scanner, prober } = await setup();
    const before = await catalogSnapshot(db);
    const saved = new SavedProbeRepository(db);

    await start(scanner);
    await prober.waitForStarted(3);
    prober.get(path("a")).resolve(PROBE_RESULT);
    // Without the file's state the result could never be matched to it again.
    prober
      .get(path("b"))
      .resolve({ ...PROBE_RESULT, fileSize: null, fileModifiedAt: null });
    await flushMicrotasks(10);
    scanner.cancel(rootFixture.id);
    prober.rejectCancelled(path("c"));
    expect(await finished(scanner)).toMatchObject({ phase: "cancelled" });
    expect(await catalogSnapshot(db)).toEqual(before);

    await start(scanner);
    await prober.waitForStarted(6);
    const resumed = prober.started.slice(3);
    expect(resumed.map((probe) => probe.savedResult)).toEqual([
      PROBE_RESULT,
      undefined,
      undefined,
    ]);
    for (const probe of resumed) {
      probe.resolve(probe.savedResult ?? PROBE_RESULT);
    }
    expect(await finished(scanner)).toMatchObject({ phase: "completed" });
    await expect(saved.find(rootFixture.id)).resolves.toEqual(new Map());
  });

  it("leaves an item's chapters not read yet when it resumes from a probe saved without them", async () => {
    const { db, scanner, prober } = await setup();
    const { chapters: _, ...older } = PROBE_RESULT;
    await db
      .insertInto("saved_probes")
      .values({
        media_root_id: rootFixture.id,
        path_key: path("a"),
        source_facts_version: SOURCE_FACTS_VERSION,
        result: JSON.stringify(older),
      })
      .execute();

    await start(scanner);
    await prober.waitForStarted(3);
    for (const probe of prober.started) {
      probe.resolve(probe.savedResult ?? PROBE_RESULT);
    }
    expect(await finished(scanner)).toMatchObject({ phase: "completed" });

    await expect(
      db
        .selectFrom("media_items")
        .select(["path_key", "chapters_version"])
        .where("path_key", "in", [path("a"), path("b"), path("c")])
        .orderBy("path_key")
        .execute(),
    ).resolves.toEqual([
      { path_key: path("a"), chapters_version: null },
      { path_key: path("b"), chapters_version: 1 },
      { path_key: path("c"), chapters_version: 1 },
    ]);
  });

  it("leaves a stopped full scan's saved probes after a new-files scan", async () => {
    const { db, scanner, prober } = await setup({
      // Just written, so the new-files scan leaves every file for later.
      readState: () =>
        Promise.resolve({
          stamp: { fileSize: 700, fileModifiedAt: FIXTURE_TIME },
          changedAt: FIXTURE_TIME,
        }),
    });
    await start(scanner);
    await prober.waitForStarted(3);
    prober.get(path("a")).resolve(PROBE_RESULT);
    await vi.waitFor(() =>
      expect(scanner.status(rootFixture.id)?.settledCount).toBe(1),
    );
    scanner.cancel(rootFixture.id);
    prober.rejectCancelled(path("b"));
    prober.rejectCancelled(path("c"));
    await finished(scanner);
    const readSaved = () => db.selectFrom("saved_probes").selectAll().execute();
    const saved = await readSaved();
    expect(saved).toHaveLength(1);

    await start(scanner, rootFixture.id, "new_files");

    expect(await finished(scanner)).toMatchObject({
      kind: "new_files",
      phase: "completed",
      recentCount: 3,
    });
    expect(await readSaved()).toEqual(saved);
  });

  it("cancels a new-files scan while it lists the root, writing nothing", async () => {
    const listing = createBarrier();
    const { db, scanner, prober } = await setup({
      discover: async () => {
        await listing.wait();
        return discoveredFiles("a");
      },
    });
    const before = await catalogSnapshot(db);
    await start(scanner, rootFixture.id, "new_files");
    await listing.reached;

    scanner.cancel(rootFixture.id);
    listing.release();

    expect(await finished(scanner)).toMatchObject({ phase: "cancelled" });
    expect(prober.started).toHaveLength(0);
    expect(await catalogSnapshot(db)).toEqual(before);
  });

  it("completes a scan whose progress cannot be saved", async () => {
    const { scanner, prober, log } = await setup();
    vi.spyOn(SavedProbeRepository.prototype, "save").mockRejectedValueOnce(
      new Error("disk full"),
    );

    await start(scanner);
    await prober.waitForStarted(3);
    prober.resolveAll(PROBE_RESULT);

    expect(await finished(scanner)).toMatchObject({ phase: "completed" });
    expect(log.lines).toContainEqual(
      expect.objectContaining({
        level: "warn",
        message: "Could not save scan progress; the scan continues",
      }),
    );
  });

  it("writes nothing to the catalog until every probe has finished", async () => {
    const { db, scanner, prober } = await setup();
    const before = await catalogSnapshot(db);

    await start(scanner);
    await prober.waitForStarted(3);
    prober.get(path("a")).resolve(PROBE_RESULT);
    prober.get(path("b")).resolve(PROBE_RESULT);
    await flushMicrotasks(10);

    expect(await catalogSnapshot(db)).toEqual(before);
    prober.get(path("c")).resolve(PROBE_RESULT);
    expect(await finished(scanner)).toMatchObject({ phase: "completed" });
  });

  it("reports an unknown root without discovery or a job", async () => {
    const { scanner, discover } = await setup();

    await expect(scanner.start("root-unknown")).resolves.toEqual({
      kind: "root_not_found",
    });
    expect(discover).not.toHaveBeenCalled();
    expect(scanner.status("root-unknown")).toBeUndefined();
  });

  it("rejects a disabled root without traversing the filesystem", async () => {
    const { db, scanner, discover } = await setup();
    await db
      .updateTable("media_roots")
      .set({ enabled: 0 })
      .where("id", "=", rootFixture.id)
      .execute();

    await expect(scanner.start(rootFixture.id)).resolves.toEqual({
      kind: "root_disabled",
    });
    expect(discover).not.toHaveBeenCalled();
    expect(scanner.status(rootFixture.id)).toBeUndefined();
  });

  it("rejects a second scan of a running root and accepts one after it ends", async () => {
    const { scanner, prober, discover } = await setup();

    const first = await start(scanner);
    await prober.waitForStarted(3);

    await expect(scanner.start(rootFixture.id)).resolves.toEqual({
      kind: "scan_in_progress",
    });
    expect(discover).toHaveBeenCalledTimes(1);
    expect(prober.started).toHaveLength(3);

    prober.resolveAll(PROBE_RESULT);
    expect(await finished(scanner)).toMatchObject({
      id: first.id,
      phase: "completed",
    });
    // A terminal job no longer blocks the next scan of its root.
    const again = await start(scanner);
    expect(again.id).not.toBe(first.id);
    await prober.waitForStarted(6);
    prober.resolveAll(PROBE_RESULT);
    expect(await finished(scanner)).toMatchObject({
      id: again.id,
      phase: "completed",
    });
  });

  it("returns copies, so a reader cannot change a job", async () => {
    const { scanner, prober } = await setup();

    const started = await start(scanner);
    started.phase = "completed";
    scanner.status(rootFixture.id)!.cancelRequested = true;

    expect(scanner.status(rootFixture.id)).toMatchObject({
      finishedAt: null,
      cancelRequested: false,
    });
    expect(scanner.status(rootFixture.id)?.phase).not.toBe("completed");
    await prober.waitForStarted(3);
    prober.resolveAll(PROBE_RESULT);
    await finished(scanner);
  });

  it("scans different roots concurrently within one shared probe limit", async () => {
    const { scanner, prober } = await setup({
      concurrency: 2,
      discover: async (rootPath) =>
        ["a", "b", "c"].map((name) => ({
          path: `${rootPath}/${name}.mkv`,
          pathKey: `${rootPath}/${name}.mkv`,
          title: name,
        })),
    });

    await start(scanner, rootFixture.id);
    await start(scanner, OTHER_ROOT_ID);
    await prober.waitForStarted(2);
    await flushMicrotasks(10);
    expect(prober.active).toBe(2);

    // The media adapter settles a timed-out probe only after its child closes,
    // so until then the probe is pending here and must keep holding its slot.
    const terminating = prober.started[0];
    await flushMicrotasks(10);
    expect(prober.started).toHaveLength(2);
    terminating.reject(new MediaProbeError("timed_out", "ffprobe timed out"));

    while (prober.active > 0) {
      prober.resolveAll(PROBE_RESULT);
      await flushMicrotasks(10);
    }

    expect(await finished(scanner, rootFixture.id)).toMatchObject({
      phase: "completed",
    });
    expect(await finished(scanner, OTHER_ROOT_ID)).toMatchObject({
      phase: "completed",
    });
    expect(prober.started).toHaveLength(6);
    expect(prober.maxActive).toBe(2);
  });

  it("queues a large root without a false listener-leak warning", async () => {
    const names = Array.from(
      { length: 20 },
      (_, i) => `file-${String(i).padStart(2, "0")}`,
    );
    const { scanner, prober } = await setup({
      concurrency: 1,
      discover: async () => discoveredFiles(...names),
    });
    const warnings: Error[] = [];
    const onWarning = (warning: Error) => warnings.push(warning);
    process.on("warning", onWarning);

    try {
      await start(scanner);
      // With one slot, each round finishes the running probe and lets the next start.
      while (scanner.status(rootFixture.id)?.phase !== "completed") {
        prober.resolveAll(PROBE_RESULT);
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(scanner.status(rootFixture.id)).toMatchObject({
        summary: { discoveredCount: 20 },
      });
      // Process warnings are emitted on a later tick.
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off("warning", onWarning);
    }

    expect(warnings.map((warning) => warning.name)).not.toContain(
      "MaxListenersExceededWarning",
    );
  });

  it("reports an inaccessible root through real discovery without changing the catalog", async () => {
    const { db, scanner } = await setup({ discover: "real" });
    await db
      .updateTable("media_roots")
      .set({ path: join(tmpdir(), "krazitv-never-created", "Movies") })
      .where("id", "=", rootFixture.id)
      .execute();
    const before = await catalogSnapshot(db);

    await start(scanner);

    expect(await finished(scanner)).toMatchObject({
      phase: "failed",
      error: {
        code: "media_root_unavailable",
        message: expect.stringContaining("Media root does not exist"),
      },
    });
    expect(await catalogSnapshot(db)).toEqual(before);
  });

  it("cancels active and queued probes, waiting for active children to close", async () => {
    const { db, scanner, prober } = await setup({ concurrency: 1 });
    const before = await catalogSnapshot(db);

    await start(scanner);
    await prober.waitForStarted(1);

    expect(scanner.cancel(rootFixture.id)).toMatchObject({
      phase: "probing",
      cancelRequested: true,
    });
    await flushMicrotasks(10);
    expect(prober.get(path("a")).signal?.aborted).toBe(true);
    // The active child has not closed yet, so the job must not be terminal.
    expect(scanner.status(rootFixture.id)?.phase).toBe("probing");

    prober.rejectCancelled(path("a"));
    expect(await finished(scanner)).toMatchObject({
      phase: "cancelled",
      settledCount: 0,
      currentPath: null,
    });
    // Queued files never started a child.
    expect(prober.started.map((probe) => probe.path)).toEqual([path("a")]);
    expect(await catalogSnapshot(db)).toEqual(before);
  });

  it("asks the TMDB refresh to check and collections for a pass once a job completes, after its root is free", async () => {
    const { scanner, prober, refreshChecks, collections } = await setup();

    await start(scanner);
    await prober.waitForStarted(3);
    expect(refreshChecks).toEqual([]);
    expect(collections.requests).toBe(0);
    for (const name of ["a", "b", "c"]) {
      prober.get(path(name)).resolve(PROBE_RESULT);
    }

    expect(await finished(scanner)).toMatchObject({ phase: "completed" });
    expect(refreshChecks).toEqual([false]);
    expect(collections.requests).toBe(1);
  });

  it("has the files waiting for a break check looked at as each scan ends, and says when none is left", async () => {
    const { scanner, prober, breakLooks } = await setup({
      discover: async (rootPath) =>
        discoveredFiles(rootPath === "/media/tv" ? "b" : "a"),
    });
    expect(scanner.isAnyRootScanning()).toBe(false);
    await start(scanner);
    await scanner.start(OTHER_ROOT_ID);
    await prober.waitForStarted(2);
    expect(scanner.isAnyRootScanning()).toBe(true);

    prober.get(path("a")).resolve(PROBE_RESULT);
    await vi.waitFor(() => expect(breakLooks).toEqual([true]));
    scanner.cancel(OTHER_ROOT_ID);
    prober.rejectCancelled(path("b"));

    await vi.waitFor(() => expect(breakLooks).toEqual([true, false]));
  });

  it.each(["scan", "new_files"] as const)(
    "counts the files a %s will have checked for breaks once the collection pass has ended",
    async (kind) => {
      const pass = createBarrier();
      const { scanner, prober, countScanned } = await setup({
        discover: vi.fn(async () => discoveredFiles("a")),
        maintenancePass: () => pass.wait(),
        readState: () =>
          Promise.resolve({
            stamp: { fileSize: 700, fileModifiedAt: 0 },
            changedAt: 0,
          }),
      });
      countScanned.mockResolvedValue(12);

      await start(
        scanner,
        rootFixture.id,
        kind === "scan" ? undefined : "new_files",
      );
      await prober.waitForStarted(1);
      prober.get(path("a")).resolve(PROBE_RESULT);
      await pass.reached;
      expect(countScanned).not.toHaveBeenCalled();
      pass.release();

      const { summary } = await finished(scanner);
      expect(summary).toMatchObject({ breakCheckCount: 12 });
      expect(countScanned.mock.calls).toEqual([
        [{ mediaRootId: rootFixture.id, scannedAt: summary?.completedAt }],
      ]);
    },
  );

  it("completes a scan whose files to check for breaks cannot be counted", async () => {
    const { scanner, prober, countScanned, log } = await setup({
      discover: vi.fn(async () => discoveredFiles("a")),
    });
    countScanned.mockRejectedValue(new Error("The disk is gone"));

    await start(scanner);
    await prober.waitForStarted(1);
    prober.get(path("a")).resolve(PROBE_RESULT);

    expect(await finished(scanner)).toMatchObject({
      phase: "completed",
      summary: { discoveredCount: 1, breakCheckCount: 0 },
    });
    expect(log.lines.map(({ level }) => level)).toEqual(["warn"]);
  });

  it("keeps a completed job committing until the collection pass it asked for ends", async () => {
    const pass = createBarrier();
    const { scanner, prober, refreshChecks } = await setup({
      maintenancePass: () => pass.wait(),
    });

    await start(scanner);
    await prober.waitForStarted(3);
    prober.resolveAll(PROBE_RESULT);
    await pass.reached;
    await flushMicrotasks(10);
    // A reader that sees the job end must read what the pass maintained.
    expect(scanner.status(rootFixture.id)).toMatchObject({
      phase: "committing",
      finishedAt: null,
    });
    expect(scanner.isScanning(rootFixture.id)).toBe(true);
    expect(refreshChecks).toEqual([]);

    pass.release();
    expect(await finished(scanner)).toMatchObject({ phase: "completed" });
    expect(refreshChecks).toEqual([false]);
  });

  it("ends a cancelled job without waiting for the collection pass, since it committed nothing", async () => {
    const pass = createBarrier();
    const { scanner, prober, maintenance } = await setup({
      concurrency: 1,
      maintenancePass: () => pass.wait(),
    });
    // A pass already running, as another writer's would be.
    const running = maintenance.request();
    await pass.reached;

    await start(scanner);
    await prober.waitForStarted(1);
    scanner.cancel(rootFixture.id);
    prober.rejectCancelled(path("a"));

    expect(await finished(scanner)).toMatchObject({ phase: "cancelled" });
    pass.release();
    await running;
  });

  it("ends a committing job at shutdown when shutdown leaves its collection pass unstarted", async () => {
    const pass = createBarrier();
    const { scanner, prober, maintenance } = await setup({
      maintenancePass: () => pass.wait(),
    });
    // The job's request waits behind this running pass for the next one.
    const running = maintenance.request();
    await pass.reached;
    await start(scanner);
    await prober.waitForStarted(3);
    prober.resolveAll(PROBE_RESULT);
    await vi.waitFor(() =>
      expect(scanner.status(rootFixture.id)?.phase).toBe("committing"),
    );

    const stopped = Promise.all([scanner.shutdown(), maintenance.shutdown()]);
    pass.release();
    await stopped;
    await running;

    expect(scanner.status(rootFixture.id)?.phase).toBe("completed");
  });

  it("asks the TMDB refresh to check once a cancelled job ends", async () => {
    const { scanner, prober, refreshChecks } = await setup({ concurrency: 1 });

    await start(scanner);
    await prober.waitForStarted(1);
    scanner.cancel(rootFixture.id);
    prober.rejectCancelled(path("a"));

    expect(await finished(scanner)).toMatchObject({ phase: "cancelled" });
    expect(refreshChecks).toEqual([false]);
  });

  it("does not commit when cancelled after the last probe settles", async () => {
    const { db, scanner, prober, schedules } = await setup();
    const before = await catalogSnapshot(db);

    await start(scanner);
    await prober.waitForStarted(3);
    prober.resolveAll(PROBE_RESULT);
    scanner.cancel(rootFixture.id);

    expect(await finished(scanner)).toMatchObject({ phase: "cancelled" });
    expect(schedules.ensureAllEnabled).not.toHaveBeenCalled();
    expect(await catalogSnapshot(db)).toEqual(before);
  });

  it("purges removed media after a completed commit, before the schedule pass", async () => {
    const calls: string[] = [];
    const { scanner, prober } = await setup({
      purge: async () => void calls.push("purge"),
      ensureAllEnabled: async () => void calls.push("schedules"),
    });

    await start(scanner);
    await prober.waitForStarted(3);
    prober.resolveAll(PROBE_RESULT);

    expect(await finished(scanner)).toMatchObject({ phase: "completed" });
    expect(calls).toEqual(["purge", "schedules"]);
  });

  it("fails without committing or purging for a root removed during the scan", async () => {
    const { db, scanner, prober, removals } = await setup();

    await start(scanner);
    await prober.waitForStarted(3);
    // A removal that passed its scan check before this scan was admitted.
    await db
      .updateTable("media_roots")
      .set({ removed_at: FIXTURE_TIME })
      .where("id", "=", rootFixture.id)
      .execute();
    const before = await catalogSnapshot(db);
    prober.resolveAll(PROBE_RESULT);

    // The status names the root; the message the owner reads never does.
    expect(await finished(scanner)).toMatchObject({
      rootId: rootFixture.id,
      phase: "failed",
      summary: null,
      error: {
        code: "media_root_not_found",
        message: expect.not.stringContaining(rootFixture.id),
      },
    });
    expect(await catalogSnapshot(db)).toEqual(before);
    expect(removals.purge).not.toHaveBeenCalled();
  });

  it("fails without committing for a root disabled during the scan", async () => {
    const { db, scanner, prober } = await setup();

    await start(scanner);
    await prober.waitForStarted(3);
    await db
      .updateTable("media_roots")
      .set({ enabled: 0 })
      .where("id", "=", rootFixture.id)
      .execute();
    const before = await catalogSnapshot(db);
    prober.resolveAll(PROBE_RESULT);

    expect(await finished(scanner)).toMatchObject({
      rootId: rootFixture.id,
      phase: "failed",
      summary: null,
      error: {
        code: "media_root_disabled",
        message: expect.not.stringContaining(rootFixture.id),
      },
    });
    expect(await catalogSnapshot(db)).toEqual(before);
  });

  it("fails the job on an unexpected probe error only after other probes settle", async () => {
    const { db, scanner, prober, log } = await setup();
    const before = await catalogSnapshot(db);

    await start(scanner);
    await prober.waitForStarted(3);

    prober.get(path("a")).reject(new TypeError("adapter bug"));
    await flushMicrotasks(10);
    expect(prober.get(path("b")).signal?.aborted).toBe(true);
    expect(scanner.status(rootFixture.id)?.phase).toBe("probing");

    prober.get(path("b")).resolve(PROBE_RESULT);
    prober.rejectCancelled(path("c"));
    expect(await finished(scanner)).toMatchObject({
      phase: "failed",
      error: { code: "scan_failed" },
    });
    expect(log.lines).toEqual([
      {
        level: "error",
        fields: expect.objectContaining({
          rootId: rootFixture.id,
          err: expect.objectContaining({ message: "adapter bug" }),
        }),
        message: expect.any(String),
      },
    ]);
    expect(await catalogSnapshot(db)).toEqual(before);
    await expect(
      new SavedProbeRepository(db).find(rootFixture.id),
    ).resolves.toEqual(new Map([[path("b"), PROBE_RESULT]]));
  });

  it("waits at shutdown for the last saved probes to be written", async () => {
    const { db, scanner, prober } = await setup();
    const saved = new SavedProbeRepository(db);
    const barrier = createBarrier();
    const save = SavedProbeRepository.prototype.save;
    vi.spyOn(SavedProbeRepository.prototype, "save").mockImplementationOnce(
      async (rootId, probes) => {
        await barrier.wait();
        await save.call(saved, rootId, probes);
      },
    );

    await start(scanner);
    await prober.waitForStarted(3);
    prober.get(path("a")).resolve(PROBE_RESULT);
    await flushMicrotasks(10);
    let shutDown = false;
    const shutdown = scanner.shutdown().then(() => {
      shutDown = true;
    });
    for (const name of ["b", "c"]) prober.rejectCancelled(path(name));
    await flushMicrotasks(20);
    expect(shutDown).toBe(false);

    barrier.release();
    await shutdown;
    await expect(saved.find(rootFixture.id)).resolves.toEqual(
      new Map([[path("a"), PROBE_RESULT]]),
    );
  });

  it("shuts down by cancelling running jobs, waiting for them, and refusing new scans", async () => {
    const { db, scanner, prober } = await setup();
    const before = await catalogSnapshot(db);

    await start(scanner);
    await prober.waitForStarted(3);
    let shutDown = false;
    const shutdown = scanner.shutdown().then(() => {
      shutDown = true;
    });
    await flushMicrotasks(10);
    expect(prober.started.every((probe) => probe.signal?.aborted)).toBe(true);
    expect(shutDown).toBe(false);

    for (const name of ["a", "b", "c"]) prober.rejectCancelled(path(name));
    await shutdown;
    expect(scanner.status(rootFixture.id)).toMatchObject({
      phase: "cancelled",
      cancelRequested: true,
    });
    await expect(scanner.start(OTHER_ROOT_ID)).resolves.toEqual({
      kind: "shutting_down",
    });
    expect(await catalogSnapshot(db)).toEqual(before);
  });

  it("lets a committing job finish its schedule pass before shutdown resolves", async () => {
    const schedulePass = createBarrier();
    const { scanner, prober } = await setup({
      ensureAllEnabled: () => schedulePass.wait(),
    });

    await start(scanner);
    await prober.waitForStarted(3);
    prober.resolveAll(PROBE_RESULT);
    await schedulePass.reached;
    let shutDown = false;
    const shutdown = scanner.shutdown().then(() => {
      shutDown = true;
    });
    await flushMicrotasks(10);
    expect(shutDown).toBe(false);
    expect(scanner.status(rootFixture.id)).toMatchObject({
      phase: "committing",
      cancelRequested: false,
    });

    schedulePass.release();
    await shutdown;
    expect(scanner.status(rootFixture.id)?.phase).toBe("completed");
  });
});
