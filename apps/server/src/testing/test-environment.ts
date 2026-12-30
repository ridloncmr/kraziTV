import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TmdbClient } from "@krazitv/media";
import { SystemRuntime } from "@krazitv/signal";
import type {
  FastifyInstance,
  FastifyServerOptions,
  RouteOptions,
} from "fastify";
import type { Kysely } from "kysely";
import { pino } from "pino";

import { buildServer, type ServerDependencies } from "../app.js";
import { AuthService } from "../auth/auth-service.js";
import { MatchChoiceService } from "../content-metadata/match-choice/match-choice-service.js";
import { CorrectionService } from "../content-metadata/corrections/correction-service.js";
import { TrackMappingService } from "../content-metadata/track-mapping/track-mapping-service.js";
import { BreakScanService } from "../break-scan/break-scan-service.js";
import { BreakScanOverview } from "../break-scan/overview/break-scan-overview.js";
import { BreakScanRepository } from "../break-scan/persistence/break-scan-repository.js";
import { CatalogScanner } from "../catalog-scan/scanner/catalog-scanner.js";
import { SavedProbeRepository } from "../catalog-scan/progress/saved-probe-repository.js";
import { CatalogScanWriter } from "../catalog-scan/writer/catalog-scan-writer.js";
import { CatalogRemovalService } from "../catalog-removal/catalog-removal-service.js";
import {
  openDatabase,
  type KraziDatabase,
  type OpenDatabaseOptions,
} from "../database/database.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { ChannelRepository } from "../channels/repository/channel-repository.js";
import { ClipTypeRepository } from "../clip-types/persistence/clip-type-repository.js";
import { ClipTypeSuggestionRepository } from "../clip-types/suggestions/clip-type-suggestion-repository.js";
import { SourceHintRepository } from "../source-hints/source-hint-repository.js";
import { BucketRepository } from "../channel-buckets/persistence/bucket-repository.js";
import { findChannelsWithCommercials } from "../channel-buckets/persistence/find-channels-with-commercials.js";
import { BreakSettingsRepository } from "../break-settings/break-settings-repository.js";
import { BroadcastProfileRepository } from "../broadcast-profiles/broadcast-profile-repository.js";
import { VideoEncoderService } from "../video-encoder/video-encoder-service.js";
import { AssignmentRepository } from "../programming-assignments/persistence/assignment-repository.js";
import { RuleRepository } from "../programming-rules/rule-repository.js";
import { ReservationRepository } from "../reservations/persistence/reservation-repository.js";
import { PlayoutService } from "../playout/playout-service.js";
import { SchedulePreview } from "../schedules/preview/schedule-preview.js";
import { ScheduleService } from "../schedules/schedule-service.js";
import { CollectionMaintenance } from "../media-collections/maintenance/collection-maintenance.js";
import { QuickLookService } from "../quick-look/quick-look-service.js";
import { MediaCollectionRepository } from "../media-collections/persistence/media-collection-repository.js";
import { MediaItemRepository } from "../media-items/persistence/media-item-repository.js";
import { MediaRootRepository } from "../media-roots/media-root-repository.js";
import type { PlexSettings } from "../plex/plex-routes.js";
import { ControlledBreakDetector } from "./controlled-break-detector.js";
import { ControlledBreakPreviewer } from "./controlled-break-previewer.js";
import { ControlledChannelStreams } from "./controlled-channel-streams.js";
import { encoderStateOver } from "./encoder-states.js";
import { ControlledProber } from "./controlled-prober.js";
import { plexSettingsFixture } from "./plex-fixtures.js";
import { RecordingChannelRuntime } from "./recording-channel-runtime.js";
import { IdleMetadataRefresh } from "./idle-metadata-refresh.js";
import { withScriptedTmdb } from "./scan-metadata.js";
import { ScriptedTmdbFetch } from "./scripted-tmdb-fetch.js";
import { findNewFiles } from "../catalog-scan/new-files/find-new-files.js";
import { findStoredDetections } from "../media-items/persistence/stored-detections.js";
import { SignedInAuthenticator } from "./signed-in-authenticator.js";

/** Every server dependency except the database, which the helper always opens. */
export type TestServerDependencies = Omit<ServerDependencies, "database">;

export interface StartTestServerOptions {
  /** Reopens an existing data directory, for restart tests; defaults to a fresh one. */
  dataDirectory?: string | undefined;
  /** Writes fixture rows before the server is built. */
  seed?: (db: Kysely<DatabaseSchema>) => Promise<void>;
  /** Replaces only the dependencies a test cares about; defaults share the same database. */
  overrides?: (
    db: Kysely<DatabaseSchema>,
    defaults: TestServerDependencies,
  ) => Partial<TestServerDependencies>;
  /** Overrides the channel routes' runtime stop deadline, for hung-stop tests. */
  channelStopTimeoutMs?: number | undefined;
  /** Replaces only the Plex settings a test cares about; the rest come from the fixture. */
  plex?: Partial<PlexSettings>;
  /** Fastify logger options; defaults to silent so test output stays clean. */
  logger?: FastifyServerOptions["logger"];
  /**
   * Who the auth gate asks. `signed-in` (the default) admits every request,
   * so suites about other domains need no cookies; `real` gates with the
   * final `auth` service, for suites about authentication and public routes.
   */
  auth?: "signed-in" | "real";
  /** Observes every route as the server registers it, for route coverage tests. */
  onRoute?: ((route: RouteOptions) => void) | undefined;
  /** A built web app to serve, such as writeWebAppFixture's; defaults to none. */
  webAppDirectory?: string | undefined;
}

export interface TestServer {
  server: FastifyInstance;
  db: Kysely<DatabaseSchema>;
  /** The dependencies the server was built with, after overrides. */
  dependencies: TestServerDependencies;
  /** Holds each check for breaks the default service starts until a test settles it. */
  breakDetector: ControlledBreakDetector;
}

const servers: FastifyInstance[] = [];
const databases: KraziDatabase[] = [];
const temporaryDirectories: string[] = [];

/**
 * Opens a migrated database that cleanUpTestEnvironment closes. Pass a data
 * directory to reopen one, for restart tests; defaults to a fresh one.
 */
export async function openTestDatabase(
  dataDirectory?: string,
  options: Omit<OpenDatabaseOptions, "dataDirectory"> = {},
): Promise<KraziDatabase> {
  const database = await openDatabase({
    ...options,
    dataDirectory: dataDirectory ?? (await createTemporaryDirectory()),
  });
  databases.push(database);
  return database;
}

/**
 * Boots the real composition over a temporary SQLite file. The default scanner
 * uses an idle ControlledProber, so tests that never scan need no ffprobe.
 */
export async function startTestServer(
  options: StartTestServerOptions = {},
): Promise<TestServer> {
  const database = await openTestDatabase(options.dataDirectory);
  await options.seed?.(database.db);

  const mediaRoots = new MediaRootRepository(database.db);
  // Removals ask the scanner whether a root is scanning, and every completed
  // scan purges. Each reaches the other through the final dependency set when
  // called, so an override of either one is followed.
  const wired: { dependencies?: TestServerDependencies } = {};
  const schedules = new ScheduleService(database.db, {
    onProgrammingChanged: () => wired.dependencies?.breakScans.lookAgain(),
  });
  const isScanning = (rootId: string) =>
    wired.dependencies?.scanner.isScanning(rootId) ?? false;
  const removals: Pick<CatalogRemovalService, "purge"> = {
    purge: async (log) => wired.dependencies?.catalogRemovals.purge(log),
  };
  const quickLookPort: Pick<QuickLookService, "forget"> = {
    forget: (rootId) => wired.dependencies?.quickLook.forget(rootId),
  };
  const breakScansPort: Pick<
    BreakScanService,
    "lookAgain" | "countScanned" | "stopRemoved"
  > = {
    lookAgain: () => wired.dependencies?.breakScans.lookAgain(),
    countScanned: async (scanned) =>
      (await wired.dependencies?.breakScans.countScanned(scanned)) ?? 0,
    stopRemoved: (removed) =>
      wired.dependencies?.breakScans.stopRemoved(removed),
  };
  // Writers ask the final maintenance service, so an override is followed.
  const collections: Pick<CollectionMaintenance, "request"> = {
    request: () =>
      wired.dependencies?.collectionMaintenance.request() ?? Promise.resolve(),
  };
  // A scripted TMDB that accepts no key, so no suite ever calls the real
  // one. Key saves and scans share it, as they share one client in index.ts.
  const tmdb = new TmdbClient({
    fetch: new ScriptedTmdbFetch().fetch,
    timeoutMs: 1_000,
  });
  const { tmdbKeys, metadata } = withScriptedTmdb(database.db, tmdb);
  const matchChoices = new MatchChoiceService(
    database.db,
    tmdbKeys,
    tmdb,
    collections,
  );
  // Built per dependency set, so the default scanner can follow overrides.
  const defaultScanner = (
    roots: MediaRootRepository,
    scheduleService: ScheduleService,
  ) =>
    new CatalogScanner({
      roots,
      prober: new ControlledProber(),
      findNewFiles: (root, options) =>
        findNewFiles(root, { db: database.db, ...options }),
      findStoredDetections: (rootId) =>
        findStoredDetections(database.db, rootId),
      savedProbes: new SavedProbeRepository(database.db),
      writer: new CatalogScanWriter(database.db),
      schedules: scheduleService,
      removals,
      metadataRefresh: new IdleMetadataRefresh(),
      quickLook: quickLookPort,
      breakScans: breakScansPort,
      collections,
      metadata,
      log: pino({ level: "silent" }),
    });
  // Built per dependency set, so default removals follow an overridden
  // schedule service.
  const defaultRemovals = (scheduleService: ScheduleService) =>
    new CatalogRemovalService(database.db, {
      schedules: scheduleService,
      isScanning,
      collections,
      breakScans: breakScansPort,
      timers: new SystemRuntime(),
    });
  // Built per dependency set, so maintenance follows an overridden schedule
  // service. Real, so server suites see automatic collections maintained.
  const defaultMaintenance = (scheduleService: ScheduleService) =>
    new CollectionMaintenance({
      db: database.db,
      schedules: scheduleService,
      log: pino({ level: "silent" }),
    });
  // Built per dependency set, so previews read on an overridden schedule
  // service's clock and programming timezone.
  const defaultPreview = (scheduleService: ScheduleService) =>
    new SchedulePreview(
      database.db,
      () => scheduleService.now(),
      scheduleService.programmingTimezone(),
    );
  const breakDetector = new ControlledBreakDetector();
  // Real, but its checks finish only when a test says so, so no suite needs FFmpeg.
  const defaultBreakScans = new BreakScanService({
    breaks: new BreakScanRepository(database.db),
    detect: breakDetector.detect,
    measureLoudness: breakDetector.measureLoudness,
    readChapters: breakDetector.readChapters,
    readState: breakDetector.readState,
    assertListed: breakDetector.assertListed,
    channelsWithCommercials: () => findChannelsWithCommercials(database.db),
    maxRunning: 1,
    isOnAir: () => false,
    isScanning: () => wired.dependencies?.scanner.isAnyRootScanning() ?? false,
    timers: new SystemRuntime(),
    now: Date.now,
    log: pino({ level: "silent" }),
  });
  // Built per dependency set, so it reports on an overridden service.
  const defaultBreakOverview = (breakScans: BreakScanService) =>
    new BreakScanOverview({
      db: database.db,
      breakScans,
      mediaItems: new MediaItemRepository(database.db),
      now: Date.now,
    });
  const auth = new AuthService(database.db);
  const defaults: TestServerDependencies = {
    auth,
    authenticator: options.auth === "real" ? auth : new SignedInAuthenticator(),
    tmdbKeys,
    matchChoices,
    corrections: new CorrectionService(database.db, collections),
    trackMappings: new TrackMappingService(
      database.db,
      tmdbKeys,
      tmdb,
      collections,
    ),
    // No background TMDB pass races what a suite asserts; refresh suites
    // drive the real service directly.
    metadataRefresh: new IdleMetadataRefresh(),
    breakScans: defaultBreakScans,
    breakOverview: defaultBreakOverview(defaultBreakScans),
    breakPreviews: new ControlledBreakPreviewer(),
    // Real, but its first pass waits 5 minutes after the server listens, so
    // no suite meets one it did not ask for.
    quickLook: new QuickLookService({
      db: database.db,
      roots: mediaRoots,
      findNewFiles: (root, options) =>
        findNewFiles(root, { db: database.db, ...options }),
      isScanning,
      timers: new SystemRuntime(),
      now: Date.now,
      log: pino({ level: "silent" }),
    }),
    mediaRoots,
    scanner: defaultScanner(mediaRoots, schedules),
    mediaItems: new MediaItemRepository(database.db),
    clipTypes: new ClipTypeRepository(database.db),
    clipTypeSuggestions: new ClipTypeSuggestionRepository(database.db),
    sourceHints: new SourceHintRepository(database.db),
    mediaCollections: new MediaCollectionRepository(database.db),
    collectionMaintenance: defaultMaintenance(schedules),
    catalogRemovals: defaultRemovals(schedules),
    channels: new ChannelRepository(database.db),
    channelRuntime: new RecordingChannelRuntime(),
    channelStreams: new ControlledChannelStreams(),
    broadcastProfiles: new BroadcastProfileRepository(database.db),
    breakSettings: new BreakSettingsRepository(database.db),
    // Finds nothing, so no suite runs a real encoder check.
    videoEncoder: new VideoEncoderService(database.db, encoderStateOver()),
    assignments: new AssignmentRepository(database.db),
    rules: new RuleRepository(database.db),
    buckets: new BucketRepository(database.db),
    reservations: new ReservationRepository(database.db),
    schedules,
    schedulePreview: defaultPreview(schedules),
    playout: new PlayoutService(database.db, schedules),
  };
  const overridden = options.overrides?.(database.db, defaults) ?? {};
  const dependencies: TestServerDependencies = { ...defaults, ...overridden };
  // A default playout service, scanner, removal service, and schedule preview
  // follow the final schedule service (and the scanner the final roots), so
  // overriding `schedules` alone keeps every consumer on one clock and one
  // service.
  if (overridden.playout === undefined) {
    dependencies.playout = new PlayoutService(
      database.db,
      dependencies.schedules,
    );
  }
  if (overridden.scanner === undefined) {
    dependencies.scanner = defaultScanner(
      dependencies.mediaRoots,
      dependencies.schedules,
    );
  }
  if (overridden.catalogRemovals === undefined) {
    dependencies.catalogRemovals = defaultRemovals(dependencies.schedules);
  }
  if (overridden.schedulePreview === undefined) {
    dependencies.schedulePreview = defaultPreview(dependencies.schedules);
  }
  if (
    overridden.breakOverview === undefined &&
    overridden.breakScans !== undefined
  ) {
    dependencies.breakOverview = defaultBreakOverview(dependencies.breakScans);
  }
  // Rebuilt only for an overridden schedule service: maintenance holds
  // pass state, so an override that took the default keeps the one instance
  // the server stops.
  if (
    overridden.collectionMaintenance === undefined &&
    overridden.schedules !== undefined
  ) {
    dependencies.collectionMaintenance = defaultMaintenance(
      dependencies.schedules,
    );
  }
  // Real gating follows an overridden auth service, so a test that steps the
  // auth clock gates on that same clock.
  if (options.auth === "real" && overridden.authenticator === undefined) {
    dependencies.authenticator = dependencies.auth;
  }
  wired.dependencies = dependencies;
  const server = buildServer(
    { database, ...dependencies },
    {
      logger: options.logger ?? false,
      channelStopTimeoutMs: options.channelStopTimeoutMs,
      plex: { ...plexSettingsFixture, ...options.plex },
      onRoute: options.onRoute,
      webAppDirectory: options.webAppDirectory,
    },
  );
  servers.push(server);
  return { server, db: database.db, dependencies, breakDetector };
}

/** Creates a directory that cleanUpTestEnvironment removes after the test. */
export async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "krazitv-test-"));
  temporaryDirectories.push(directory);
  return directory;
}

/**
 * Closes servers and databases before removing directories, because an open
 * SQLite file keeps its directory locked on Windows. Call from afterEach.
 */
export async function cleanUpTestEnvironment(): Promise<void> {
  // Servers close their own database too; close() is idempotent, so the
  // second close from the databases list is harmless.
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(databases.splice(0).map((database) => database.close()));
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
}
