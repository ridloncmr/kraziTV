import { availableParallelism } from "node:os";

import {
  assertStillListed,
  BreakPreviewer,
  createMediaProber,
  detectBreaks,
  readChapters,
  readFileState,
  TmdbClient,
} from "@krazitv/media";
import { NodeProcessSpawner } from "@krazitv/process";
import { detectCatchUpRate, SystemRuntime } from "@krazitv/signal";
import { pino } from "pino";

import { buildServer } from "./app.js";
import { AuthService } from "./auth/auth-service.js";
import { MetadataMatchRepository } from "./content-metadata/persistence/metadata-match-repository.js";
import { MatchChoiceService } from "./content-metadata/match-choice/match-choice-service.js";
import { CorrectionService } from "./content-metadata/corrections/correction-service.js";
import { TrackMappingService } from "./content-metadata/track-mapping/track-mapping-service.js";
import { MetadataRefreshService } from "./content-metadata/refresh/metadata-refresh-service.js";
import { TmdbKeyService } from "./content-metadata/tmdb-key/tmdb-key-service.js";
import { resolveDataDirectory } from "./config/data-directory.js";
import { loadEnvFile } from "./config/env-file.js";
import { findBuiltWebApp } from "./web-app/web-app-routes.js";
import { openDatabase } from "./database/database.js";
import { MediaRootRepository } from "./media-roots/media-root-repository.js";
import { MediaItemRepository } from "./media-items/persistence/media-item-repository.js";
import { CollectionMaintenance } from "./media-collections/maintenance/collection-maintenance.js";
import { MediaCollectionRepository } from "./media-collections/persistence/media-collection-repository.js";
import { ChannelRepository } from "./channels/repository/channel-repository.js";
import { ClipTypeRepository } from "./clip-types/persistence/clip-type-repository.js";
import { ClipTypeSuggestionRepository } from "./clip-types/suggestions/clip-type-suggestion-repository.js";
import { SourceHintRepository } from "./source-hints/source-hint-repository.js";
import { BucketRepository } from "./channel-buckets/persistence/bucket-repository.js";
import { findChannelsWithCommercials } from "./channel-buckets/persistence/find-channels-with-commercials.js";
import { BreakSettingsRepository } from "./break-settings/break-settings-repository.js";
import { BroadcastProfileRepository } from "./broadcast-profiles/broadcast-profile-repository.js";
import { composeVideoEncoding } from "./video-encoder/video-encoding-composition.js";
import { composeChannelStreamManager } from "./channels/runtime/channel-stream-composition.js";
import { toSignalLogger } from "./channels/runtime/signal-log.js";
import { AssignmentRepository } from "./programming-assignments/persistence/assignment-repository.js";
import { RuleRepository } from "./programming-rules/rule-repository.js";
import { ReservationRepository } from "./reservations/persistence/reservation-repository.js";
import { SchedulePreview } from "./schedules/preview/schedule-preview.js";
import { ScheduleService } from "./schedules/schedule-service.js";
import { PlayoutService } from "./playout/playout-service.js";
import { SavedProbeRepository } from "./catalog-scan/progress/saved-probe-repository.js";
import { CatalogScanWriter } from "./catalog-scan/writer/catalog-scan-writer.js";
import { CatalogScanner } from "./catalog-scan/scanner/catalog-scanner.js";
import { ConcurrencyLimitedProber } from "./catalog-scan/scanner/concurrency-limited-prober.js";
import { BreakScanService } from "./break-scan/break-scan-service.js";
import { BreakScanOverview } from "./break-scan/overview/break-scan-overview.js";
import { BreakScanRepository } from "./break-scan/persistence/break-scan-repository.js";
import { CatalogRemovalService } from "./catalog-removal/catalog-removal-service.js";
import { QuickLookService } from "./quick-look/quick-look-service.js";
import { parseProbeConfig } from "./config/probe.js";
import { parseFfmpegFontFile, parseFfmpegPath } from "./config/ffmpeg.js";
import { parseTunerConfig } from "./config/tuner.js";
import { resolveProgrammingTimezone } from "./config/programming-timezone.js";
import { findNewFiles } from "./catalog-scan/new-files/find-new-files.js";
import { findStoredDetections } from "./media-items/persistence/stored-detections.js";
import {
  networkBaseUrl,
  parseCorsOrigins,
  parseListenConfig,
  parsePublicBaseUrl,
} from "./config/network.js";

// Read before any setting so `.env` configures everything below.
const envFile = loadEnvFile();
const { host, port } = parseListenConfig(process.env);
const publicBaseUrl = parsePublicBaseUrl(process.env.PUBLIC_BASE_URL, port);
const tuner = parseTunerConfig(process.env);
const corsOrigins = parseCorsOrigins(process.env.CORS_ORIGINS);
const dataDirectory = resolveDataDirectory(
  process.env.KRAZITV_DATA_DIR,
  process.cwd(),
);
// Created first so startup configuration, the stream runtime, and scan jobs
// all log through the same logger.
const logger = pino();
if (envFile) {
  logger.info({ envFile }, "Loaded settings from .env");
}
// Parsed before opening the database so invalid configuration fails fast.
const probeConfig = parseProbeConfig(process.env);
const ffmpegPath = parseFfmpegPath(process.env);
const offAirFontFile = parseFfmpegFontFile(process.env, process.platform);
const programmingTimezone = resolveProgrammingTimezone(process.env, logger);
const webAppDirectory = findBuiltWebApp();
if (webAppDirectory === undefined) {
  logger.info("No built web app found; run npm run build to serve it here");
}
const database = await openDatabase({ dataDirectory });

const auth = new AuthService(database.db);
// One client for the process: its request queue keeps key saves and every
// scan's lookups together under TMDB's rate ceiling. The timeout is long
// enough for a slow TMDB answer, short enough that a key save never hangs.
const tmdb = new TmdbClient({ timeoutMs: 10_000 });
const tmdbKeys = new TmdbKeyService(database.db, tmdb);
const mediaRoots = new MediaRootRepository(database.db);
const mediaItems = new MediaItemRepository(database.db);
const clipTypes = new ClipTypeRepository(database.db);
const clipTypeSuggestions = new ClipTypeSuggestionRepository(database.db);
const sourceHints = new SourceHintRepository(database.db);
const mediaCollections = new MediaCollectionRepository(database.db);
const channels = new ChannelRepository(database.db);
const broadcastProfiles = new BroadcastProfileRepository(database.db);
const breakSettings = new BreakSettingsRepository(database.db);
const assignments = new AssignmentRepository(database.db);
const rules = new RuleRepository(database.db);
const buckets = new BucketRepository(database.db);
const reservations = new ReservationRepository(database.db);
// A change to a channel's shows may leave files to check for breaks; the
// closure resolves the checks when one is applied.
const schedules = new ScheduleService(database.db, {
  programmingTimezone,
  onProgrammingChanged: () => breakScans.lookAgain(),
});
// Reads on the writer's clock and timezone, so previews match what it writes.
const schedulePreview = new SchedulePreview(
  database.db,
  () => schedules.now(),
  schedules.programmingTimezone(),
);
const playout = new PlayoutService(database.db, schedules);

// Every writer of facts automatic collections match on asks this one
// service for a pass after it commits.
const collectionMaintenance = new CollectionMaintenance({
  db: database.db,
  schedules,
  log: logger,
});
const matchChoices = new MatchChoiceService(
  database.db,
  tmdbKeys,
  tmdb,
  collectionMaintenance,
);
const corrections = new CorrectionService(database.db, collectionMaintenance);
const trackMappings = new TrackMappingService(
  database.db,
  tmdbKeys,
  tmdb,
  collectionMaintenance,
);
const runtime = new SystemRuntime();
// Removal asks the scanner whether a root is scanning, and every completed
// scan purges; removal also stops a check for breaks in what it removed. The
// closures resolve the scanner and the checks when a removal runs.
const catalogRemovals = new CatalogRemovalService(database.db, {
  schedules,
  isScanning: (rootId): boolean => scanner.isScanning(rootId),
  collections: collectionMaintenance,
  breakScans: { stopRemoved: (removed) => breakScans.stopRemoved(removed) },
  timers: runtime,
});
// Shares the TMDB client with scans and never refreshes a root a scan or
// retry job holds; the closure resolves the scanner when a pass runs, and
// the scanner asks for a pass whenever a job ends.
const metadataRefresh = new MetadataRefreshService({
  db: database.db,
  tmdbKeys,
  tmdb,
  isScanning: (rootId): boolean => scanner.isScanning(rootId),
  timers: runtime,
  now: () => runtime.now(),
  log: logger,
  collections: collectionMaintenance,
});
// The daily look and Scan new files share this one comparison.
const findNewFilesOn: ConstructorParameters<
  typeof CatalogScanner
>[0]["findNewFiles"] = (root, options) =>
  findNewFiles(root, { db: database.db, ...options });
// Never looks at a root a job holds; the closure resolves the scanner when a
// pass runs, and the scanner tells it when a scan completes.
const quickLook = new QuickLookService({
  db: database.db,
  roots: mediaRoots,
  findNewFiles: findNewFilesOn,
  isScanning: (rootId): boolean => scanner.isScanning(rootId),
  timers: runtime,
  now: () => runtime.now(),
  log: logger,
});
// Checks and previews give way to channels and everything else.
const breakDecodeSpawner = new NodeProcessSpawner({
  lowPriority: {
    onFailure: (err) =>
      logger.warn({ err }, "Could not lower the priority of FFmpeg or ffprobe"),
  },
});
// Never starts a check beside a scan; the closure resolves the scanner when a
// check could start, and the scanner tells it when a scan ends.
const breakScans = new BreakScanService({
  breaks: new BreakScanRepository(database.db),
  detect: (path, facts, stop) =>
    detectBreaks(
      path,
      facts,
      { ffmpegPath, spawner: breakDecodeSpawner },
      stop,
    ),
  readChapters: (path, signal) =>
    readChapters(
      path,
      {
        ffprobePath: probeConfig.ffprobePath,
        timeoutMs: probeConfig.timeoutMs,
        spawner: breakDecodeSpawner,
      },
      signal,
    ),
  readState: readFileState,
  assertListed: assertStillListed,
  channelsWithCommercials: () => findChannelsWithCommercials(database.db),
  maxRunning: Math.max(1, Math.floor(availableParallelism() / 2)),
  isScanning: (): boolean => scanner.isAnyRootScanning(),
  timers: runtime,
  now: () => runtime.now(),
  log: logger,
});
const breakOverview = new BreakScanOverview({
  db: database.db,
  breakScans,
  mediaItems,
  now: () => runtime.now(),
});
const breakPreviews = new BreakPreviewer({
  ffmpegPath,
  spawner: breakDecodeSpawner,
});
// One limited prober serves every scan so the ffprobe budget is process-wide.
// Built after schedules and the logger: each completed scan job ensures schedules.
const scanner = new CatalogScanner({
  roots: mediaRoots,
  prober: new ConcurrencyLimitedProber(
    createMediaProber({
      ffprobePath: probeConfig.ffprobePath,
      ffmpegPath,
      timeoutMs: probeConfig.timeoutMs,
    }),
    probeConfig.concurrency,
  ),
  findNewFiles: findNewFilesOn,
  findStoredDetections: (rootId) => findStoredDetections(database.db, rootId),
  savedProbes: new SavedProbeRepository(database.db),
  writer: new CatalogScanWriter(database.db),
  schedules,
  removals: catalogRemovals,
  metadataRefresh,
  quickLook,
  breakScans,
  collections: collectionMaintenance,
  metadata: {
    tmdbKeys,
    metadataMatches: new MetadataMatchRepository(database.db),
    tmdb,
  },
  log: logger,
});
const { videoEncoder, packager } = composeVideoEncoding({
  db: database.db,
  log: logger,
  runtime,
  ffmpegPath,
  // Waited for, because the first tune needs it; FFmpeg answers in well under
  // a second, and one that hangs is given up on after five.
  hasCatchUpRate: await detectCatchUpRate({
    spawner: new NodeProcessSpawner(),
    timers: runtime,
    logger: toSignalLogger(logger),
    ffmpegPath,
  }),
  offAirFontFile,
});
const channelStreams = composeChannelStreamManager({
  db: database.db,
  playout,
  channels,
  log: logger,
  programmingTimezone,
  packager,
  runtime,
});

const server = buildServer(
  {
    database,
    auth,
    // The gate checks sessions against the same service that issues them.
    authenticator: auth,
    tmdbKeys,
    matchChoices,
    corrections,
    trackMappings,
    metadataRefresh,
    breakScans,
    breakOverview,
    breakPreviews,
    quickLook,
    mediaRoots,
    scanner,
    mediaItems,
    mediaCollections,
    collectionMaintenance,
    catalogRemovals,
    channels,
    // Disable and delete stop the same workers that serve tunes.
    channelRuntime: channelStreams,
    channelStreams,
    broadcastProfiles,
    breakSettings,
    videoEncoder,
    clipTypes,
    clipTypeSuggestions,
    sourceHints,
    assignments,
    rules,
    buckets,
    reservations,
    schedules,
    schedulePreview,
    playout,
  },
  {
    loggerInstance: logger,
    plex: {
      publicBaseUrl,
      ...tuner,
      listenHost: host,
      networkBaseUrl: networkBaseUrl(port),
    },
    ...(corsOrigins ? { corsOrigins } : {}),
    webAppDirectory,
  },
);

try {
  await server.listen({ host, port });
} catch (error) {
  await server.close();
  throw error;
}

/** Below the ten seconds Docker gives a container to stop. */
const EXIT_GRACE_MS = 5_000;

/**
 * Cancels scans, then closes Fastify and SQLite through its hooks, when the
 * operator stops the process. Node then exits by itself unless a file read on
 * a dead drive still holds one of its threads. `process.exit()` waits for that
 * thread too, so the process ends itself by repeating the signal, whose
 * handler has already run its one time. The timer never delays a normal exit.
 * As PID 1 in a container the repeated signal is ignored, and the container's
 * own stop timeout ends the process.
 */
function shutdown(signal: NodeJS.Signals): void {
  void server.close().then(() => {
    setTimeout(() => {
      // The shared logger writes on the same threads, too late or never here.
      pino(pino.destination({ sync: true })).warn(
        "A drive stopped answering, so kraziTV is ending itself",
      );
      process.kill(process.pid, signal);
    }, EXIT_GRACE_MS).unref();
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
