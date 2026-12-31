// Test-only scanner wiring for enrichment suites; production code must never import this module.
import { join, resolve } from "node:path";

import type { MediaProber, TmdbClient } from "@krazitv/media";
import type { FastifyInstance, FastifyServerOptions } from "fastify";
import type { Insertable, Kysely } from "kysely";
import { expect, vi } from "vitest";

import { MatchChoiceService } from "../content-metadata/match-choice/match-choice-service.js";
import { TrackMappingService } from "../content-metadata/track-mapping/track-mapping-service.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import type { MediaRootTable } from "../database/schema/media-root-table.js";
import type { CollectionMaintenance } from "../media-collections/maintenance/collection-maintenance.js";
import { MediaRootRepository } from "../media-roots/media-root-repository.js";
import type { QuickLookService } from "../quick-look/quick-look-service.js";
import type { ScanStatus } from "../catalog-scan/contracts.js";
import type { RetryScope } from "../content-metadata/contracts.js";
import { CatalogScanner } from "../catalog-scan/scanner/catalog-scanner.js";
import { isRunning } from "../catalog-scan/scanner/scan-job.js";
import { SavedProbeRepository } from "../catalog-scan/progress/saved-probe-repository.js";
import { CatalogScanWriter } from "../catalog-scan/writer/catalog-scan-writer.js";
import { send, waitForScan } from "./api-requests.js";
import { itemFixtureAt, rootFixture } from "./catalog-fixtures.js";
import { RecordingCollectionMaintenance } from "./recording-collection-maintenance.js";
import { PROBE_RESULT } from "./discovery-fixtures.js";
import { idleBreakScans } from "./idle-break-scans.js";
import { recordingLog } from "./recording-log.js";
import { IdleMetadataRefresh } from "./idle-metadata-refresh.js";
import {
  SCAN_FIREFLY,
  SCRIPTED_TMDB_KEY as KEY,
  metadataProber,
  scriptedTmdb,
  withScriptedTmdb,
} from "./scan-metadata.js";
import { findNewFiles } from "../catalog-scan/new-files/find-new-files.js";
import { findStoredDetections } from "../media-items/persistence/stored-detections.js";
import { openTestDatabase, startTestServer } from "./test-environment.js";

// A native root path, since path hints read folders with this platform's rules.
export const ROOT = resolve(rootFixture.path);

interface SetupOptions {
  /** Saves the owner's key before scanning; defaults to true. */
  key?: boolean;
  /** Paths below the fixture root that each scan discovers. */
  files: string[];
  /** Fails the probe of these paths below the root. */
  probeFailures?: string[];
  /** Probed durations by path below the root, read at each probe. */
  durations?: ReadonlyMap<string, number>;
  /** Wraps the real client, for a lookup that fails in a way TMDB cannot. */
  tmdb?: (client: TmdbClient) => Partial<TmdbClient>;
}

/** The maintenance a scanner asks for its passes. */
type AskedMaintenance = Pick<CollectionMaintenance, "request">;

/**
 * Wires a scanner with real persistence and the real TMDB client over a
 * scripted TMDB. The prober is returned so a test can spy on its probes, and
 * `forgotten` lists each root whose waiting files the scanner cleared. Passes
 * are only counted, in `collections`, unless `maintenance` runs them.
 */
export async function setupEnrichmentScan(
  options: SetupOptions & { maintenance?: AskedMaintenance },
) {
  const { db } = await openTestDatabase();
  await seedEnrichment(db, options.key ?? true);
  const { tmdb, client } = scriptedTmdb();
  const prober = metadataProber(
    ROOT,
    options.probeFailures ?? [],
    options.durations,
  );
  const collections = new RecordingCollectionMaintenance();
  const forgotten: string[] = [];
  const scanner = enrichmentScanner(
    db,
    withScriptedTmdb(db, client),
    options,
    { forget: (rootId) => void forgotten.push(rootId) },
    prober,
    options.maintenance ?? collections,
  );
  return { db, scanner, tmdb, prober, collections, forgotten };
}

/**
 * Boots the real server composition with the enrichment scanner, and match
 * choices and track mappings asking the same scripted TMDB, so route tests
 * scan real decisions. Each asks the server's real collection maintenance,
 * the one the server stops, for its passes. A `logger` lets a test read
 * what the routes log; the server is silent without one. A scan's end has the
 * server look for breaks, whose checks `breakDetector` holds.
 */
export async function startEnrichmentServer(
  options: SetupOptions & { logger?: FastifyServerOptions["logger"] },
) {
  const { tmdb, client } = scriptedTmdb();
  const { server, db, dependencies, breakDetector } = await startTestServer({
    logger: options.logger,
    seed: (db) => seedEnrichment(db, options.key ?? true),
    overrides: (
      db,
      { collectionMaintenance: collections, quickLook, breakScans },
    ) => {
      // One key service for the key routes and the scanner, as index.ts
      // shares it, so a test can save the owner's key through Set up TMDB's
      // route after a keyless scan and the next lookup reads it.
      const scripted = withScriptedTmdb(db, client);
      const { tmdbKeys } = scripted;
      return {
        tmdbKeys,
        scanner: enrichmentScanner(
          db,
          scripted,
          options,
          quickLook,
          undefined,
          collections,
          breakScans,
        ),
        matchChoices: new MatchChoiceService(db, tmdbKeys, client, collections),
        trackMappings: new TrackMappingService(
          db,
          tmdbKeys,
          client,
          collections,
        ),
      };
    },
  });
  return { server, db, tmdb, dependencies, breakDetector };
}

/** Scans the fixture root through the routes and waits for the job to end. */
export async function scanThroughRoutes(server: FastifyInstance) {
  const started = await send(
    server,
    "POST",
    `/media-roots/${rootFixture.id}/scan`,
  );
  expect(started.status).toBe(202);
  return waitForScan(server, rootFixture.id);
}

/** Reads the ID of the cataloged item at `file` below the root. */
export async function idOf(
  server: FastifyInstance,
  file: string,
): Promise<string> {
  const { body } = await send(server, "GET", "/media-items?limit=200");
  const { items } = body as { items: { id: string; path: string }[] };
  const item = items.find((candidate) => candidate.path === join(ROOT, file));
  if (item === undefined) throw new Error(`${file} is not cataloged`);
  return item.id;
}

// Saves the fixture root at ROOT and, when `key` is set, the owner's key.
async function seedEnrichment(
  db: Kysely<DatabaseSchema>,
  key: boolean,
): Promise<void> {
  await addRoot({ db }, rootFixture);
  if (key) await saveOwnerKey(db);
}

/**
 * Saves a root at its native path, as the fixture root is saved at ROOT,
 * since path hints read folders with this platform's rules.
 */
export async function addRoot(
  { db }: { db: Kysely<DatabaseSchema> },
  root: Insertable<MediaRootTable>,
): Promise<void> {
  const path = resolve(root.path);
  await db
    .insertInto("media_roots")
    .values({ ...root, path, path_key: path })
    .execute();
}

/**
 * Catalogs `file` below a saved root as a scan without a TMDB key leaves it:
 * available and never looked up, with no decision row.
 */
export async function catalogNotLookedUp(
  { db }: { db: Kysely<DatabaseSchema> },
  rootId: string,
  file: string,
): Promise<void> {
  const root = await db
    .selectFrom("media_roots")
    .select("path")
    .where("id", "=", rootId)
    .executeTakeFirstOrThrow();
  await db
    .insertInto("media_items")
    .values(
      itemFixtureAt(`${rootId}:${file}`, join(root.path, file), {
        media_root_id: rootId,
      }),
    )
    .execute();
}

/**
 * Saves the key the scripted TMDB accepts, as Set up TMDB stores it, so a
 * test can save it after a keyless scan or while a scan runs.
 */
export async function saveOwnerKey(db: Kysely<DatabaseSchema>): Promise<void> {
  await db.updateTable("server_settings").set({ tmdb_api_key: KEY }).execute();
}

// A scanner with real persistence that discovers `files` below ROOT and
// looks up through the caller's scripted key service and client.
function enrichmentScanner(
  db: Kysely<DatabaseSchema>,
  { metadata }: ReturnType<typeof withScriptedTmdb>,
  { files, probeFailures = [], durations, tmdb: wrap }: SetupOptions,
  quickLook: Pick<QuickLookService, "forget">,
  prober: MediaProber = metadataProber(ROOT, probeFailures, durations),
  collections: AskedMaintenance = new RecordingCollectionMaintenance(),
  breakScans: typeof idleBreakScans = idleBreakScans,
): CatalogScanner {
  let time = 1_704_067_200_000;
  return new CatalogScanner({
    roots: new MediaRootRepository(db),
    prober,
    findNewFiles: (root, options) =>
      findNewFiles(root, {
        db,
        ...options,
        // No file is on disk, so each reads as the prober says it is.
        readState: async () => {
          const { fileSize, fileModifiedAt } = PROBE_RESULT;
          return {
            stamp: { fileSize, fileModifiedAt },
            changedAt: fileModifiedAt,
          };
        },
      }),
    findStoredDetections: (rootId) => findStoredDetections(db, rootId),
    savedProbes: new SavedProbeRepository(db),
    writer: new CatalogScanWriter(db),
    schedules: { ensureAllEnabled: async () => {} },
    removals: { purge: async () => {} },
    breakScans,
    metadataRefresh: new IdleMetadataRefresh(),
    quickLook,
    collections,
    log: recordingLog(),
    metadata: {
      ...metadata,
      // A wrapper keeps the real client's surface, so the cast adds nothing.
      tmdb: wrap ? (wrap(metadata.tmdb) as TmdbClient) : metadata.tmdb,
    },
    discover: async () =>
      files.map((file) => {
        const path = join(ROOT, file);
        return { path, pathKey: path, title: file };
      }),
    now: () => (time += 1_000),
  });
}

type EnrichmentScan = Awaited<ReturnType<typeof setupEnrichmentScan>>;

// Waits for a root's job, the fixture root's by default, to reach its
// terminal status.
export function waitForScanEnd(
  { scanner }: EnrichmentScan,
  rootId: string = rootFixture.id,
): Promise<ScanStatus> {
  return vi.waitFor(() => {
    const status = scanner.status(rootId);
    if (status === undefined || isRunning(status)) throw new Error("running");
    return status;
  });
}

// Starts a scan of the fixture root, a full one by default, and waits for its
// terminal status.
export async function scanToEnd(
  context: EnrichmentScan,
  kind?: "new_files",
): Promise<ScanStatus> {
  const started = await context.scanner.start(rootFixture.id, kind);
  if (started.kind !== "started") throw new Error(started.kind);
  return waitForScanEnd(context);
}

// Starts a lookup retry over `scope` and waits for its terminal status.
export async function retryToEnd(
  context: EnrichmentScan,
  scope: RetryScope,
): Promise<ScanStatus> {
  const started = await context.scanner.retry(scope);
  if (started.kind !== "started") throw new Error(started.kind);
  return waitForScanEnd(context);
}

// Reads the ID of the cataloged item at `file` below the root.
export async function itemId({ db }: EnrichmentScan, file: string) {
  const row = await db
    .selectFrom("media_items")
    .select("id")
    .where("path", "=", join(ROOT, file))
    .executeTakeFirstOrThrow();
  return row.id;
}

// Reads each item's match decision by the item's path below the root.
export async function matchDecisions({ db }: EnrichmentScan) {
  const rows = await db
    .selectFrom("metadata_matches")
    .innerJoin(
      "media_items",
      "media_items.id",
      "metadata_matches.media_item_id",
    )
    .select(["media_items.path", "state", "extra", "lookup_error"])
    .orderBy("media_items.path")
    .execute();
  return rows.map((row) => ({
    file: row.path.slice(ROOT.length + 1).replaceAll("\\", "/"),
    state: row.state,
    extra: row.extra === 1,
    lookupError: row.lookup_error,
  }));
}

// Patches one item's corrections and returns the status and answered item.
export function correct(server: FastifyInstance, id: string, change: object) {
  return send(server, "PATCH", `/metadata/corrections/${id}`, change);
}

// Reads one item's effective metadata through the item route.
export async function metadataOf(server: FastifyInstance, id: string) {
  const { body } = await send(server, "GET", `/media-items/${id}`);
  return (body as { metadata: Record<string, unknown> }).metadata;
}

// Boots a server over `files`, with Firefly known to TMDB, and scans once.
export async function scannedWithFirefly(
  files: string[],
  options: { key?: boolean } = {},
) {
  const context = await startEnrichmentServer({ files, ...options });
  context.tmdb.series.push(SCAN_FIREFLY);
  await scanThroughRoutes(context.server);
  return context;
}

// Scans `files` while TMDB is unreachable, so every lookup fails, then
// brings TMDB back.
export async function scannedWithFailures(files: string[]) {
  const context = await setupEnrichmentScan({ files });
  context.tmdb.series.push(SCAN_FIREFLY);
  context.tmdb.unreachable = true;
  await scanToEnd(context);
  context.tmdb.unreachable = false;
  return context;
}

/** A root-relative movie path shared by retry admission and enrichment cases. */
export const ALIEN_PATH = "Alien (1979)/movie.mkv";

// Scans `files` once with their fixture durations, then returns the server,
// the durations map a test changes to replace a file, and the probe
// failures list a test extends to break one.
export async function scannedOnce(files: string[]) {
  const durations = new Map<string, number>();
  const probeFailures: string[] = [];
  const { server } = await startEnrichmentServer({
    files,
    durations,
    probeFailures,
  });
  await scanThroughRoutes(server);
  return { server, durations, probeFailures };
}

// Asks to keep an item's match.
export function keep(
  server: Awaited<ReturnType<typeof scannedOnce>>["server"],
  id: string,
) {
  return send(server, "POST", `/metadata/matches/${id}/keep`);
}

/** Bonus material whose duration never decides a movie or episode match. */
export const EXTRA_PATH = "Alien (1979)/Featurettes/making-of.mkv";
