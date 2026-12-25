// Spec 0002 acceptance: the whole catalog slice over HTTP, a real temporary
// SQLite file, and a real media directory. Only ffprobe is replaced.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";

import { MediaProbeError, type MediaProbeResult } from "@krazitv/media";
import type { FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { RecordingCollectionMaintenance } from "../testing/recording-collection-maintenance.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { send, waitForScan } from "../testing/api-requests.js";
import { ControlledProber } from "../testing/controlled-prober.js";
import { IdleMetadataRefresh } from "../testing/idle-metadata-refresh.js";
import { PROBE_RESULT } from "../testing/discovery-fixtures.js";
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
import { findStoredDetections } from "../media-items/persistence/stored-detections.js";
import { withoutTmdbKey } from "../testing/scan-metadata.js";

interface RunningServer {
  server: FastifyInstance;
  db: Kysely<DatabaseSchema>;
  prober: ControlledProber;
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
  const { server, db } = await startTestServer({
    dataDirectory,
    overrides: (db, { mediaRoots, schedules, catalogRemovals }) => ({
      scanner: new CatalogScanner({
        roots: mediaRoots,
        prober: new ConcurrencyLimitedProber(prober, 4),
        findStoredDetections: (rootId) => findStoredDetections(db, rootId),
        savedProbes: new SavedProbeRepository(db),
        writer: new CatalogScanWriter(db),
        schedules,
        removals: catalogRemovals,
        metadataRefresh: new IdleMetadataRefresh(),
        collections: new RecordingCollectionMaintenance(),
        metadata: withoutTmdbKey(),
        log: recordingLog(),
      }),
    }),
  });
  probers.push(prober);
  return { server, db, prober };
}

// Starts a scan job, settles each file's probe with the outcome chosen by
// filename, and returns the job's terminal status, or the refusal when it never started.
async function scan(
  { server, prober }: RunningServer,
  rootId: string,
  outcomes: Record<string, ProbeOutcome> = {},
) {
  const alreadyStarted = prober.started.length;
  const started = await send(server, "POST", `/media-roots/${rootId}/scan`);
  if (started.status !== 202) return started;
  await prober.waitForStarted(alreadyStarted + Object.keys(outcomes).length);
  for (const probe of prober.started.slice(alreadyStarted)) {
    const outcome = outcomes[basename(probe.path)];
    if (outcome === undefined)
      throw new Error(`Unexpected probe ${probe.path}`);
    if (outcome instanceof MediaProbeError) probe.reject(outcome);
    else probe.resolve(outcome);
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
