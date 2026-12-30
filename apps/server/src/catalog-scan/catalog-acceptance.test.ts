// Spec 0002 acceptance: the whole catalog slice over HTTP, a real temporary
// SQLite file, and a real media directory. Only ffprobe and the clock are replaced.
import { mkdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";

import {
  MediaProbeError,
  readFileState,
  type MediaProbeResult,
} from "@krazitv/media";
import type { FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RecordingCollectionMaintenance } from "../testing/recording-collection-maintenance.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { send, waitForScan } from "../testing/api-requests.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { collectionFixture } from "../testing/catalog-fixtures.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { insertCollectionAssignment } from "../testing/schedule-fixtures.js";
import { BreakScanService } from "../break-scan/break-scan-service.js";
import { BreakScanRepository } from "../break-scan/persistence/break-scan-repository.js";
import { ControlledProber } from "../testing/controlled-prober.js";
import { IdleMetadataRefresh } from "../testing/idle-metadata-refresh.js";
import { PROBE_RESULT } from "../testing/discovery-fixtures.js";
import { manualClock, type ManualClock } from "../testing/manual-clock.js";
import { ManualTimers } from "../testing/manual-timers.js";
import { recordingLog } from "../testing/recording-log.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  startTestServer,
} from "../testing/test-environment.js";
import { SavedProbeRepository } from "./progress/saved-probe-repository.js";
import { CatalogScanWriter } from "./writer/catalog-scan-writer.js";
import { CatalogScanner } from "./scanner/catalog-scanner.js";
import { ConcurrencyLimitedProber } from "./scanner/concurrency-limited-prober.js";
import { findNewFiles } from "./new-files/find-new-files.js";
import { findStoredDetections } from "../media-items/persistence/stored-detections.js";
import { withoutTmdbKey } from "../testing/scan-metadata.js";

interface RunningServer {
  server: FastifyInstance;
  db: Kysely<DatabaseSchema>;
  prober: ControlledProber;
  /** Looks for breaks in the fixture channel's shows, as if it had commercials. */
  breakDetector: ControlledBreakDetector;
  /** An hour ahead of the files a test writes, so none may still be copying. */
  clock: ManualClock;
}

type ProbeOutcome = MediaProbeResult | MediaProbeError;

const probers: ControlledProber[] = [];

afterEach(async () => {
  // A failed assertion can leave probes pending, and shutdown waits for them, so
  // cancel them first; otherwise the test hangs and SQLite keeps the directory locked.
  for (const probe of probers.splice(0).flatMap((prober) => prober.started)) {
    probe.reject(new MediaProbeError("cancelled", "ffprobe was cancelled"));
  }
  await cleanUpTestEnvironment();
});

// Composes the server the way index.ts does, swapping only ffprobe for a controlled double.
async function startServer(dataDirectory: string): Promise<RunningServer> {
  const prober = new ControlledProber();
  const breakDetector = new ControlledBreakDetector();
  const clock = manualClock(Date.now() + 60 * 60_000);
  const { server, db } = await startTestServer({
    dataDirectory,
    overrides: (db, { mediaRoots, schedules, catalogRemovals, quickLook }) => {
      const breakScans = new BreakScanService({
        breaks: new BreakScanRepository(db),
        detect: breakDetector.detect,
        measureLoudness: breakDetector.measureLoudness,
        readChapters: breakDetector.readChapters,
        readState: breakDetector.readState,
        assertListed: breakDetector.assertListed,
        channelsWithCommercials: async () => [channelFixture.id],
        maxRunning: 1,
        isOnAir: () => false,
        isScanning: (): boolean => scanner.isAnyRootScanning(),
        timers: new ManualTimers(),
        now: clock.now,
        log: recordingLog(),
      });
      const scanner = new CatalogScanner({
        roots: mediaRoots,
        prober: new ConcurrencyLimitedProber(prober, 4),
        findNewFiles: (root, options) => findNewFiles(root, { db, ...options }),
        findStoredDetections: (rootId) => findStoredDetections(db, rootId),
        savedProbes: new SavedProbeRepository(db),
        writer: new CatalogScanWriter(db),
        schedules,
        removals: catalogRemovals,
        breakScans,
        metadataRefresh: new IdleMetadataRefresh(),
        quickLook,
        collections: new RecordingCollectionMaintenance(),
        metadata: withoutTmdbKey(),
        log: recordingLog(),
        now: clock.now,
      });
      return { scanner, breakScans };
    },
  });
  probers.push(prober);
  return { server, db, prober, breakDetector, clock };
}

// Starts a scan job, settles each file's probe with the outcome chosen by
// filename and, as the real prober does, the file's real size and time, and
// returns the job's terminal status, or the refusal when it never started.
async function scan(
  { server, prober }: RunningServer,
  rootId: string,
  outcomes: Record<string, ProbeOutcome> = {},
  body?: { kind: "scan" | "new_files" },
) {
  const alreadyStarted = prober.started.length;
  const started = await send(
    server,
    "POST",
    `/media-roots/${rootId}/scan`,
    body,
  );
  if (started.status !== 202) return started;
  await prober.waitForStarted(alreadyStarted + Object.keys(outcomes).length);
  for (const probe of prober.started.slice(alreadyStarted)) {
    const outcome = outcomes[basename(probe.path)];
    if (outcome === undefined)
      throw new Error(`Unexpected probe ${probe.path}`);
    if (outcome instanceof MediaProbeError) probe.reject(outcome);
    else {
      const { signal } = new AbortController();
      const { stamp } = await readFileState(probe.path, { signal });
      probe.resolve({ ...outcome, ...stamp });
    }
  }
  return { status: 200, body: await waitForScan(server, rootId) };
}

// Reads the public catalog projection, which is what later slices will consume.
async function listItems({ server }: RunningServer) {
  const response = await server.inject({ method: "GET", url: "/media-items" });
  expect(response.statusCode).toBe(200);
  return response.json().items;
}

// Reads the public root projection, including each root's last successful scan time.
async function listRoots({ server }: RunningServer) {
  const response = await server.inject({ method: "GET", url: "/media-roots" });
  return response.json();
}

describe("media catalog acceptance", () => {
  it("builds, persists, reconciles, and protects the catalog end to end", async () => {
    const workspace = await createTemporaryDirectory();
    const dataDirectory = join(workspace, "data");
    const mediaDirectory = join(workspace, "Movies");
    await mkdir(mediaDirectory);
    for (const name of ["Alpha.mkv", "Bravo.mp4", "Charlie.mkv"]) {
      await writeFile(join(mediaDirectory, name), "not really media");
    }

    // Create a root and scan it: every discovered file becomes an available item.
    const first = await startServer(dataDirectory);
    const created = await first.server.inject({
      method: "POST",
      url: "/media-roots",
      payload: { path: mediaDirectory },
    });
    expect(created.statusCode).toBe(201);
    const rootId: string = created.json().id;

    const firstScan = await scan(first, rootId, {
      "Alpha.mkv": { ...PROBE_RESULT, durationMs: 1_000 },
      "Bravo.mp4": {
        ...PROBE_RESULT,
        durationMs: 2_000,
        hasAudio: false,
        audio: null,
      },
      "Charlie.mkv": {
        ...PROBE_RESULT,
        durationMs: 3_000,
        hasVideo: false,
        video: null,
      },
    });
    expect(firstScan.body).toMatchObject({ phase: "completed" });
    expect(firstScan.body.summary).toMatchObject({
      rootId,
      discoveredCount: 3,
      probedCount: 3,
      probeFailedCount: 0,
      missingCount: 0,
    });
    const scanned = await listItems(first);
    expect(scanned).toEqual([
      expect.objectContaining({
        mediaRootId: rootId,
        path: join(mediaDirectory, "Alpha.mkv"),
        title: "Alpha",
        durationMs: 1_000,
        hasAudio: true,
        hasVideo: true,
        status: "available",
      }),
      expect.objectContaining({
        title: "Bravo",
        durationMs: 2_000,
        hasAudio: false,
        status: "available",
      }),
      expect.objectContaining({
        title: "Charlie",
        durationMs: 3_000,
        hasAudio: true,
        hasVideo: false,
        status: "available",
      }),
    ]);

    // Restart on the same database file: the catalog is unchanged.
    await first.server.close();
    const second = await startServer(dataDirectory);
    expect(await listItems(second)).toEqual(scanned);

    // Remove one file and fail another's probe: the removed item goes missing and
    // both keep their last known metadata; the healthy file picks up new metadata.
    await rm(join(mediaDirectory, "Charlie.mkv"));
    const rescan = await scan(second, rootId, {
      "Alpha.mkv": { ...PROBE_RESULT, durationMs: 1_500 },
      "Bravo.mp4": new MediaProbeError("timed_out", "ffprobe timed out"),
    });
    expect(rescan.body.summary).toMatchObject({
      discoveredCount: 2,
      probedCount: 1,
      probeFailedCount: 1,
      missingCount: 1,
    });
    const reconciled = await listItems(second);
    expect(reconciled).toEqual([
      expect.objectContaining({
        title: "Alpha",
        durationMs: 1_500,
        status: "available",
        probeError: null,
      }),
      expect.objectContaining({
        title: "Bravo",
        durationMs: 2_000,
        hasAudio: false,
        status: "probe_failed",
        probeError: "timed_out: ffprobe timed out",
      }),
      expect.objectContaining({
        title: "Charlie",
        durationMs: 3_000,
        hasAudio: true,
        status: "missing",
      }),
    ]);
    // Item identity survives reconciliation.
    expect(reconciled.map(({ id }: { id: string }) => id)).toEqual(
      scanned.map(({ id }: { id: string }) => id),
    );

    // The same directory cannot be registered twice.
    const duplicate = await second.server.inject({
      method: "POST",
      url: "/media-roots",
      payload: { path: `${mediaDirectory}${sep}` },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error.code).toBe("media_root_duplicate");

    // A disabled root refuses to scan and leaves the catalog alone.
    const setEnabled = (enabled: boolean) =>
      second.server.inject({
        method: "PATCH",
        url: `/media-roots/${rootId}`,
        payload: { enabled },
      });
    expect((await setEnabled(false)).statusCode).toBe(200);
    const disabledScan = await scan(second, rootId);
    expect(disabledScan.status).toBe(409);
    expect(disabledScan.body.error.code).toBe("media_root_disabled");
    expect(await listItems(second)).toEqual(reconciled);

    // A root that went offline fails its scan without marking anything missing.
    expect((await setEnabled(true)).statusCode).toBe(200);
    const rootsBefore = await listRoots(second);
    // Removed rather than renamed: rm retries while Windows briefly holds new files.
    await rm(mediaDirectory, { recursive: true, maxRetries: 5 });
    const offlineScan = await scan(second, rootId);
    expect(offlineScan.body).toMatchObject({
      phase: "failed",
      error: { code: "media_root_unavailable" },
    });
    expect(await listItems(second)).toEqual(reconciled);
    // Only the root's latest scan job changed; lastScannedAt did not.
    expect(await listRoots(second)).toEqual(
      rootsBefore.map((root: object) => ({ ...root, scan: offlineScan.body })),
    );
  });

  // Programming spec 0001: unmatched media shows a fallback title from its path hints.
  it("titles items from their folder hierarchy and refreshes older titles on rescan", async () => {
    const workspace = await createTemporaryDirectory();
    const mediaDirectory = join(workspace, "TV");
    const files = [
      join("Firefly", "Season 1", "s01e05.mp4"),
      join("Alien (1979)", "movie.mkv"),
      join("Downloads", "s02e01.mkv"),
      join("Firefly", "Featurettes", "making-of.mkv"),
    ];
    for (const file of files) {
      await mkdir(join(mediaDirectory, dirname(file)), { recursive: true });
      await writeFile(join(mediaDirectory, file), "not really media");
    }
    const outcomes = Object.fromEntries(
      files.map((file) => [basename(file), PROBE_RESULT]),
    );
    const running = await startServer(join(workspace, "data"));
    const created = await send(running.server, "POST", "/media-roots", {
      path: mediaDirectory,
    });
    const rootId = (created.body as { id: string }).id;
    // Reads each item's title by its path below the root.
    const titlesByPath = async () => {
      const items = (await listItems(running)) as {
        path: string;
        title: string;
      }[];
      return Object.fromEntries(
        items.map(({ path, title }) => [
          path.slice(mediaDirectory.length + 1),
          title,
        ]),
      );
    };

    await scan(running, rootId, outcomes);
    const expected = {
      [files[0]]: "Firefly – S01E05",
      [files[1]]: "Alien (1979)",
      [files[2]]: "s02e01",
      [files[3]]: "making-of",
    };
    expect(await titlesByPath()).toEqual(expected);

    // An item cataloged before path hints existed carries its filename title;
    // the next scan replaces it.
    await running.db
      .updateTable("media_items")
      .set({ title: "s01e05" })
      .where("title", "=", "Firefly – S01E05")
      .execute();
    await scan(running, rootId, outcomes);
    expect(await titlesByPath()).toEqual(expected);
  });
});

// Spec 0013: a new-files scan of a root that a full scan has cataloged.
describe("scanning only new files", () => {
  // Starts a server over a real folder of `names` and scans all of it once.
  async function scannedRoot(...names: string[]) {
    const workspace = await createTemporaryDirectory();
    const directory = join(workspace, "Movies");
    await mkdir(directory);
    for (const name of names) await writeFile(join(directory, name), "media");
    const running = await startServer(join(workspace, "data"));
    const created = await send(running.server, "POST", "/media-roots", {
      path: directory,
    });
    const rootId = (created.body as { id: string }).id;
    const probing = (files: string[]) =>
      Object.fromEntries(files.map((file) => [file, PROBE_RESULT]));
    await scan(running, rootId, probing(names));
    return {
      ...running,
      rootId,
      file: (name: string) => join(directory, name),
      items: () => listItems(running),
      fullScan: (...files: string[]) => scan(running, rootId, probing(files)),
      /** Fails on a probe of any file but the ones named. */
      scanNewFiles: async (outcomes: string[] | Record<string, ProbeOutcome>) =>
        (
          await scan(
            running,
            rootId,
            Array.isArray(outcomes) ? probing(outcomes) : outcomes,
            { kind: "new_files" },
          )
        ).body,
    };
  }

  it.each(["scan", "new_files"] as const)(
    "looks for breaks in a channel's file that is back, once a job of kind %s ends",
    async (kind) => {
      const root = await scannedRoot("Alpha.mkv", "Bravo.mkv");
      const { db, file, fullScan, breakDetector, clock } = root;
      await rm(file("Bravo.mkv"));
      clock.advance(1_000);
      await fullScan("Alpha.mkv");
      const { id } = await db
        .selectFrom("media_items")
        .select("id")
        .where("status", "=", "missing")
        .executeTakeFirstOrThrow();
      await db.insertInto("channels").values(channelFixture).execute();
      await db
        .insertInto("media_collections")
        .values(collectionFixture)
        .execute();
      await db
        .insertInto("media_collection_items")
        .values({
          media_collection_id: collectionFixture.id,
          media_item_id: id,
          position: 0,
          created_at: 0,
        })
        .execute();
      await insertCollectionAssignment(db);

      clock.advance(1_000);
      await writeFile(file("Bravo.mkv"), "media");
      const { signal } = new AbortController();
      const { stamp } = await readFileState(file("Bravo.mkv"), { signal });
      breakDetector.stamps.set(file("Bravo.mkv"), stamp);
      // An hour long, or the channel's schedule takes thousands of entries.
      const outcomes = {
        "Bravo.mkv": { ...PROBE_RESULT, durationMs: 60 * 60_000 },
        ...(kind === "scan" && { "Alpha.mkv": PROBE_RESULT }),
      };
      await scan(root, root.rootId, outcomes, { kind });

      await vi.waitFor(() =>
        expect(breakDetector.started.map(({ path }) => path)).toEqual([
          file("Bravo.mkv"),
        ]),
      );
    },
  );

  it("adds one new file with exactly one probe, and records no full scan", async () => {
    const { prober, clock, file, ...root } = await scannedRoot("Alpha.mkv");
    const [{ lastScannedAt }] = await listRoots({ ...root, prober, clock });
    const before = await root.items();
    clock.advance(1_000);
    await writeFile(file("Bravo.mkv"), "media");

    expect(await root.scanNewFiles(["Bravo.mkv"])).toMatchObject({
      kind: "new_files",
      phase: "completed",
      discoveredCount: 1,
      recentCount: 0,
      settledCount: 1,
      summary: {
        discoveredCount: 1,
        recentCount: 0,
        probedCount: 1,
        missingCount: 0,
      },
    });
    expect(prober.started.map(({ path }) => path)).toEqual([
      file("Alpha.mkv"),
      file("Bravo.mkv"),
    ]);
    expect(await root.items()).toEqual([
      ...before,
      expect.objectContaining({ title: "Bravo", status: "available" }),
    ]);
    const [scanned] = await listRoots({ ...root, prober, clock });
    expect(lastScannedAt).not.toBeNull();
    expect(scanned.lastScannedAt).toBe(lastScannedAt);
  });

  it("leaves a later full scan to read the added file again", async () => {
    const root = await scannedRoot("Alpha.mkv");
    await writeFile(root.file("Bravo.mkv"), "media");
    await root.scanNewFiles(["Bravo.mkv"]);
    const before = root.prober.started.length;

    await root.fullScan("Alpha.mkv", "Bravo.mkv");

    // A saved result would let the real prober skip the file.
    expect(
      root.prober.started
        .slice(before)
        .map(({ path, savedResult }) => ({ path, savedResult })),
    ).toEqual([
      { path: root.file("Alpha.mkv"), savedResult: undefined },
      { path: root.file("Bravo.mkv"), savedResult: undefined },
    ]);
  });

  it("probes nothing and completes when nothing is new", async () => {
    const { prober, ...root } = await scannedRoot("Alpha.mkv");
    const before = await root.items();

    expect(await root.scanNewFiles([])).toMatchObject({
      phase: "completed",
      summary: {
        discoveredCount: 0,
        recentCount: 0,
        probedCount: 0,
        missingCount: 0,
      },
    });
    expect(prober.started).toHaveLength(1);
    expect(await root.items()).toEqual(before);
  });

  it("probes a changed file again and keeps its ID", async () => {
    const root = await scannedRoot("Alpha.mkv", "Bravo.mkv");
    const [alpha, bravo] = await root.items();
    await writeFile(root.file("Alpha.mkv"), "longer media");

    await root.scanNewFiles({
      "Alpha.mkv": { ...PROBE_RESULT, durationMs: 9_000 },
    });

    expect(await root.items()).toEqual([
      expect.objectContaining({ id: alpha.id, durationMs: 9_000 }),
      bravo,
    ]);
  });

  it("reports a changed file that cannot be read once, not every time", async () => {
    const root = await scannedRoot("Alpha.mkv");
    await writeFile(root.file("Alpha.mkv"), "broken");

    expect(
      await root.scanNewFiles({
        "Alpha.mkv": new MediaProbeError("timed_out", "ffprobe timed out"),
      }),
    ).toMatchObject({ summary: { discoveredCount: 1, probeFailedCount: 1 } });
    expect(await root.scanNewFiles([])).toMatchObject({
      summary: { discoveredCount: 0, missingCount: 0 },
    });
    expect(await root.items()).toMatchObject([{ status: "probe_failed" }]);
  });

  it("leaves one available item when a file is replaced under a new name", async () => {
    const root = await scannedRoot("Episode.avi");
    await rm(root.file("Episode.avi"));
    await writeFile(root.file("Episode.mkv"), "media");

    expect(await root.scanNewFiles(["Episode.mkv"])).toMatchObject({
      summary: { discoveredCount: 1, missingCount: 1 },
    });
    expect(await root.items()).toMatchObject([
      { path: root.file("Episode.avi"), status: "missing" },
      { path: root.file("Episode.mkv"), status: "available" },
    ]);
  });

  it("makes a missing file that is back available again", async () => {
    const root = await scannedRoot("Alpha.mkv", "Bravo.mkv");
    const before = await root.items();
    await rename(root.file("Bravo.mkv"), root.file("Bravo.away"));
    expect(await root.scanNewFiles([])).toMatchObject({
      summary: { missingCount: 1 },
    });
    await rename(root.file("Bravo.away"), root.file("Bravo.mkv"));

    await root.scanNewFiles(["Bravo.mkv"]);

    expect(await root.items()).toMatchObject(
      before.map(({ id }: { id: string }) => ({ id, status: "available" })),
    );
  });

  it("leaves out a file the owner deleted until a full scan brings it back", async () => {
    const root = await scannedRoot("Alpha.mkv", "Bravo.mkv");
    const [, bravo] = await root.items();
    const removal = await send(root.server, "POST", "/catalog-removals", {
      target: { mediaItemIds: [bravo.id] },
    });
    expect(removal.status).toBe(200);

    expect(await root.scanNewFiles([])).toMatchObject({ phase: "completed" });
    expect(await root.items()).toMatchObject([{ title: "Alpha" }]);

    await root.fullScan("Alpha.mkv", "Bravo.mkv");
    expect(await root.items()).toMatchObject([
      { title: "Alpha", status: "available" },
      { title: "Bravo", status: "available" },
    ]);
  });

  it("still leaves out a deleted file after a full scan of an unmounted drive", async () => {
    const root = await scannedRoot("Alpha.mkv", "Bravo.mkv");
    const [, bravo] = await root.items();
    await send(root.server, "POST", "/catalog-removals", {
      target: { mediaItemIds: [bravo.id] },
    });
    // An unmounted drive leaves its empty folder behind.
    const drive = dirname(root.file("Alpha.mkv"));
    await rename(drive, `${drive}-unmounted`);
    await mkdir(drive);
    await root.fullScan();
    expect(await root.items()).toMatchObject([{ status: "missing" }]);
    await rm(drive, { recursive: true });
    await rename(`${drive}-unmounted`, drive);

    await root.scanNewFiles(["Alpha.mkv"]);

    expect(await root.items()).toMatchObject([
      { title: "Alpha", status: "available" },
    ]);
  });

  it("still leaves out a deleted file after a full scan while its subfolder was unmounted", async () => {
    const root = await scannedRoot("Alpha.mkv");
    const tv = root.file("TV");
    await mkdir(tv);
    await writeFile(join(tv, "Bravo.mkv"), "media");
    await writeFile(join(tv, "Charlie.mkv"), "media");
    await root.fullScan("Alpha.mkv", "Bravo.mkv", "Charlie.mkv");
    const [, bravo] = await root.items();
    await send(root.server, "POST", "/catalog-removals", {
      target: { mediaItemIds: [bravo.id] },
    });
    // Outside the root, so the scan lists Alpha alone.
    const unmounted = `${dirname(tv)}-tv`;
    await rename(tv, unmounted);
    await mkdir(tv);
    await root.fullScan("Alpha.mkv");
    await rm(tv, { recursive: true });
    await rename(unmounted, tv);

    await root.scanNewFiles(["Charlie.mkv"]);

    expect(await root.items()).toMatchObject([
      { title: "Alpha", status: "available" },
      { title: "Charlie", status: "available" },
    ]);
  });

  it("counts files written a minute ago, and neither probes them nor marks them missing", async () => {
    const root = await scannedRoot("Alpha.mkv", "Bravo.mkv");
    const before = await root.items();
    await writeFile(root.file("Bravo.mkv"), "still copying");
    await writeFile(root.file("Charlie.mkv"), "still copying");
    const aMinuteAgo = (root.clock.now() - 60_000) / 1_000;
    await utimes(root.file("Charlie.mkv"), aMinuteAgo, aMinuteAgo);
    await utimes(root.file("Bravo.mkv"), aMinuteAgo, aMinuteAgo);

    expect(await root.scanNewFiles([])).toMatchObject({
      phase: "completed",
      recentCount: 2,
      summary: { discoveredCount: 0, recentCount: 2, missingCount: 0 },
    });
    expect(await root.items()).toEqual(before);

    root.clock.advance(15 * 60_000);
    expect(await root.scanNewFiles(["Bravo.mkv", "Charlie.mkv"])).toMatchObject(
      {
        summary: { discoveredCount: 2, recentCount: 0, probedCount: 2 },
      },
    );
  });

  it("fails without marking anything missing when a cataloged root lists no files", async () => {
    const root = await scannedRoot("Alpha.mkv");
    const before = await root.items();
    await rm(root.file("Alpha.mkv"));

    expect(await root.scanNewFiles([])).toMatchObject({
      kind: "new_files",
      phase: "failed",
      error: { code: "media_root_unavailable" },
      summary: null,
    });
    expect(await root.items()).toEqual(before);
  });
});
