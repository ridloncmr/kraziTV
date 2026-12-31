import cors from "@fastify/cors";
import type { BreakPreviewer } from "@krazitv/media";
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyServerOptions,
  type RouteOptions,
} from "fastify";

import type { AuthService } from "./auth/auth-service.js";
import type { RequestAuthenticator } from "./auth/contracts.js";
import { registerAuthGate } from "./auth/gate/auth-gate.js";
import { withLoopbackAliases } from "./auth/gate/request-origin.js";
import { registerAccountRoutes } from "./auth/routes/account-routes.js";
import { registerAuthRoutes } from "./auth/routes/auth-routes.js";
import { registerApiErrorHandlers } from "./http/api-error.js";
import { registerTmdbKeyRoutes } from "./content-metadata/tmdb-key/tmdb-key-routes.js";
import type { TmdbKeyService } from "./content-metadata/tmdb-key/tmdb-key-service.js";
import { registerMatchChoiceRoutes } from "./content-metadata/match-choice/match-choice-routes.js";
import type { MatchChoiceService } from "./content-metadata/match-choice/match-choice-service.js";
import { registerCorrectionRoutes } from "./content-metadata/corrections/correction-routes.js";
import type { CorrectionService } from "./content-metadata/corrections/correction-service.js";
import { registerTrackMappingRoutes } from "./content-metadata/track-mapping/track-mapping-routes.js";
import type { TrackMappingService } from "./content-metadata/track-mapping/track-mapping-service.js";
import type { MetadataRefreshService } from "./content-metadata/refresh/metadata-refresh-service.js";
import type { MediaRootRepository } from "./media-roots/media-root-repository.js";
import { registerMediaRootRoutes } from "./media-roots/media-root-routes.js";
import type { CatalogScanner } from "./catalog-scan/scanner/catalog-scanner.js";
import { registerCatalogScanRoutes } from "./catalog-scan/routes/catalog-scan-routes.js";
import { toApiScanStatus } from "./catalog-scan/routes/api-scan-status.js";
import type { CatalogRemovalService } from "./catalog-removal/catalog-removal-service.js";
import { registerCatalogRemovalRoutes } from "./catalog-removal/routes/catalog-removal-routes.js";
import type { MediaItemRepository } from "./media-items/persistence/media-item-repository.js";
import { registerMediaItemRoutes } from "./media-items/routes/media-item-routes.js";
import type { CollectionMaintenance } from "./media-collections/maintenance/collection-maintenance.js";
import type { MediaCollectionRepository } from "./media-collections/persistence/media-collection-repository.js";
import { registerMediaCollectionRoutes } from "./media-collections/routes/media-collection-routes.js";
import { registerCollectionExclusionRoutes } from "./media-collections/routes/collection-exclusion-routes.js";
import { registerRecommendationRoutes } from "./media-collections/routes/recommendation-routes.js";
import type { ChannelRepository } from "./channels/repository/channel-repository.js";
import type { ChannelRuntime, ChannelStreams } from "./channels/contracts.js";
import { registerChannelRoutes } from "./channels/routes/channel-routes.js";
import { ChannelLifecycleLock } from "./channels/runtime/channel-lifecycle-lock.js";
import {
  DEFAULT_CHANNEL_STOP_TIMEOUT_MS,
  stopChannelUnderLock,
  type StopInterrupted,
} from "./channels/runtime/settle-runtime-stop.js";
import { registerChannelStreamRoutes } from "./channels/routes/channel-stream-routes.js";
import { registerBreakSettingsRoutes } from "./break-settings/break-settings-routes.js";
import type { BreakSettingsRepository } from "./break-settings/break-settings-repository.js";
import type { BroadcastProfileRepository } from "./broadcast-profiles/broadcast-profile-repository.js";
import { registerBroadcastProfileRoutes } from "./broadcast-profiles/broadcast-profile-routes.js";
import type { BucketRepository } from "./channel-buckets/persistence/bucket-repository.js";
import { registerBucketRoutes } from "./channel-buckets/routes/bucket-routes.js";
import { registerBumperRoutes } from "./channel-buckets/routes/bumper-routes.js";
import type { ClipTypeRepository } from "./clip-types/persistence/clip-type-repository.js";
import { registerClipTypeRoutes } from "./clip-types/routes/clip-type-routes.js";
import { registerClipTypeSuggestionRoutes } from "./clip-types/routes/clip-type-suggestion-routes.js";
import type { ClipTypeSuggestionRepository } from "./clip-types/suggestions/clip-type-suggestion-repository.js";
import type { SourceHintRepository } from "./source-hints/source-hint-repository.js";
import { registerSourceHintRoutes } from "./source-hints/source-hint-routes.js";
import type { AssignmentRepository } from "./programming-assignments/persistence/assignment-repository.js";
import { registerAssignmentRoutes } from "./programming-assignments/routes/assignment-routes.js";
import { registerMarathonSettingsRoutes } from "./programming-assignments/routes/marathon-settings-routes.js";
import { registerProgrammingPreviewRoutes } from "./programming-assignments/routes/programming-preview-routes.js";
import { registerProgrammingRebuildRoutes } from "./programming-assignments/routes/programming-rebuild-routes.js";
import type { RuleRepository } from "./programming-rules/rule-repository.js";
import { registerRuleRoutes } from "./programming-rules/rule-routes.js";
import type { ReservationRepository } from "./reservations/persistence/reservation-repository.js";
import { registerReservationRoutes } from "./reservations/routes/reservation-routes.js";
import { registerPlayoutRoutes } from "./playout/routes/playout-routes.js";
import { registerPlexRoutes, type PlexSettings } from "./plex/plex-routes.js";
import type { PlayoutService } from "./playout/playout-service.js";
import { registerScheduleRoutes } from "./schedules/routes/schedule-routes.js";
import type { SchedulePreview } from "./schedules/preview/schedule-preview.js";
import type { ScheduleService } from "./schedules/schedule-service.js";
import type { BreakScanService } from "./break-scan/break-scan-service.js";
import type { BreakScanOverview } from "./break-scan/overview/break-scan-overview.js";
import { registerBreakOverviewRoutes } from "./break-scan/routes/break-overview-routes.js";
import { registerBreakPreviewRoutes } from "./break-scan/routes/break-preview-routes.js";
import { registerBreakScanRoutes } from "./break-scan/routes/break-scan-routes.js";
import type { QuickLookService } from "./quick-look/quick-look-service.js";
import { registerQuickLookRoutes } from "./quick-look/quick-look-routes.js";
import type { VideoEncoderService } from "./video-encoder/video-encoder-service.js";
import { registerVideoEncoderRoutes } from "./video-encoder/video-encoder-routes.js";
import { registerWebAppRoutes } from "./web-app/web-app-routes.js";

const DEFAULT_CORS_ORIGINS = ["http://127.0.0.1:5173"];

type BuildServerOptions = FastifyServerOptions & {
  /** Normalized browser origins, as parseCorsOrigins returns them. */
  corsOrigins?: string[];
  /** How long a channel disable, delete, re-enable, or interrupt waits for its runtime stop. */
  channelStopTimeoutMs?: number | undefined;
  /** Required so Plex URLs always come from parsed configuration, never a second default. */
  plex: PlexSettings;
  /**
   * Observes every route as it registers, before the first one, so a test can
   * prove each route was decided public or gated.
   */
  onRoute?: ((route: RouteOptions) => void) | undefined;
  /** The built web app to serve at `/`; left out, the server is API-only. */
  webAppDirectory?: string | undefined;
};

export type ServerDatabaseLifecycle = {
  close(): Promise<void>;
};

export type ServerDependencies = {
  database: ServerDatabaseLifecycle;
  auth: AuthService;
  /** What the auth gate asks; production passes the same service as `auth`. */
  authenticator: RequestAuthenticator;
  tmdbKeys: TmdbKeyService;
  matchChoices: MatchChoiceService;
  corrections: CorrectionService;
  trackMappings: TrackMappingService;
  /** Started once the server is ready and shut down before the database closes. */
  metadataRefresh: Pick<MetadataRefreshService, "checkNow" | "shutdown">;
  /** Checks files for breaks once the server is ready; stopped at shutdown. */
  breakScans: BreakScanService;
  /** Reports on what `breakScans` has done and has left. */
  breakOverview: Pick<BreakScanOverview, "status" | "list">;
  /** Shows a file around a break when asked; stopped at shutdown. */
  breakPreviews: Pick<BreakPreviewer, "frame" | "clip" | "shutdown">;
  /** Looks for new files once the server listens; stopped at shutdown. */
  quickLook: QuickLookService;
  mediaRoots: MediaRootRepository;
  scanner: CatalogScanner;
  mediaItems: MediaItemRepository;
  clipTypes: ClipTypeRepository;
  clipTypeSuggestions: ClipTypeSuggestionRepository;
  sourceHints: SourceHintRepository;
  mediaCollections: MediaCollectionRepository;
  /** Passes once at boot, and stops before the database closes. */
  collectionMaintenance: Pick<CollectionMaintenance, "request" | "shutdown">;
  catalogRemovals: CatalogRemovalService;
  channels: ChannelRepository;
  channelRuntime: ChannelRuntime;
  channelStreams: ChannelStreams;
  broadcastProfiles: BroadcastProfileRepository;
  breakSettings: BreakSettingsRepository;
  /** Checks for a hardware encoder once the server listens; stopped at shutdown. */
  videoEncoder: VideoEncoderService;
  assignments: AssignmentRepository;
  rules: RuleRepository;
  buckets: BucketRepository;
  reservations: ReservationRepository;
  schedules: ScheduleService;
  /** Reads windows and previews on the same clock and timezone as `schedules`. */
  schedulePreview: SchedulePreview;
  playout: PlayoutService;
};

/**
 * Regenerates channels with rules once when the server starts under a
 * different programming timezone than schedules were generated in. A
 * failure is logged, not thrown: the timezone stays unrecorded, so the next
 * startup tries again, and startup still ensures coverage.
 */
async function applyProgrammingTimezone(
  schedules: ScheduleService,
  log: FastifyBaseLogger,
): Promise<void> {
  try {
    const result = await schedules.applyProgrammingTimezone(log);
    if (result?.kind === "changed") {
      log.info(
        {
          previous: result.previous,
          programmingTimezone: schedules.programmingTimezone(),
          channelIds: result.channelIds,
        },
        "Programming timezone changed; regenerated the channels whose rules or breaks read it",
      );
    }
  } catch (err) {
    log.warn({ err }, "Applying the programming timezone change failed");
  }
}

/** Registers HTTP behavior without opening production infrastructure. */
function registerRoutes(
  server: FastifyInstance,
  dependencies: ServerDependencies,
  corsOrigins: string[],
  channelStopTimeoutMs: number,
  plex: PlexSettings,
): void {
  registerApiErrorHandlers(server);
  // One lock per server, so every route that stops a channel's runtime
  // serializes with every other lifecycle change of that channel.
  const lifecycle = new ChannelLifecycleLock();
  // @fastify/cors allows only GET, HEAD and POST by default; the Web UI also
  // edits and deletes. Credentials let the web app send its session cookie.
  void server.register(cors, {
    origin: corsOrigins,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
    credentials: true,
  });
  // The public base URL is the origin browsers reach kraziTV at too, so it
  // decides the cookie's Secure flag and is always an allowed write origin.
  const publicOrigin = new URL(plex.publicBaseUrl);
  const secureCookie = publicOrigin.protocol === "https:";
  const allowedOrigins = new Set([
    ...withLoopbackAliases(publicOrigin.origin),
    ...corsOrigins,
  ]);
  // After CORS and before every route; see registerAuthGate.
  registerAuthGate(server, dependencies.authenticator, {
    allowedOrigins,
    secureCookie,
  });

  server.get("/health", async () => ({ status: "ok" }));
  registerAuthRoutes(server, dependencies.auth, {
    secureCookie,
    allowedOrigins,
    publicBaseUrl: plex.publicBaseUrl,
  });
  registerAccountRoutes(server, dependencies.auth);
  registerTmdbKeyRoutes(server, dependencies.tmdbKeys);
  registerMatchChoiceRoutes(
    server,
    dependencies.matchChoices,
    dependencies.mediaItems,
  );
  registerCorrectionRoutes(
    server,
    dependencies.corrections,
    dependencies.mediaItems,
  );
  registerTrackMappingRoutes(server, dependencies.trackMappings);
  registerMediaRootRoutes(
    server,
    dependencies.mediaRoots,
    (rootId) => {
      const status = dependencies.scanner.status(rootId);
      return status === undefined ? null : toApiScanStatus(status);
    },
    () => dependencies.mediaItems.countMatchesByRoot(),
    () => dependencies.clipTypes.listRootTypes(),
    () => dependencies.quickLook.waitingFiles(),
    (pathKey) => dependencies.catalogRemovals.reclaimRemovedPath(pathKey),
    dependencies.breakScans,
  );
  registerCatalogScanRoutes(
    server,
    dependencies.scanner,
    dependencies.mediaRoots,
  );
  registerMediaItemRoutes(server, dependencies.mediaItems);
  registerClipTypeRoutes(
    server,
    dependencies.clipTypes,
    dependencies.schedules,
    dependencies.breakScans,
  );
  registerClipTypeSuggestionRoutes(
    server,
    dependencies.clipTypeSuggestions,
    dependencies.schedules,
    dependencies.breakScans,
  );
  registerBreakScanRoutes(server, dependencies.breakScans);
  registerBreakOverviewRoutes(server, dependencies.breakOverview);
  registerBreakPreviewRoutes(
    server,
    dependencies.breakPreviews,
    dependencies.mediaItems,
  );
  registerSourceHintRoutes(
    server,
    dependencies.sourceHints,
    dependencies.mediaItems,
  );
  // Stops a channel's worker after a change the owner chose to interrupt.
  const stopInterrupted: StopInterrupted = (channelId, log) =>
    stopChannelUnderLock(
      lifecycle,
      dependencies.channelRuntime,
      channelStopTimeoutMs,
      log,
      { channelId, reason: "interrupted" },
    );
  registerCatalogRemovalRoutes(
    server,
    dependencies.catalogRemovals,
    stopInterrupted,
  );
  registerMediaCollectionRoutes(
    server,
    dependencies.mediaCollections,
    dependencies.schedules,
  );
  registerCollectionExclusionRoutes(
    server,
    dependencies.mediaCollections,
    dependencies.schedules,
  );
  registerRecommendationRoutes(server, dependencies.mediaCollections);
  registerChannelRoutes(
    server,
    dependencies.channels,
    dependencies.channelRuntime,
    dependencies.schedules,
    dependencies.breakScans,
    lifecycle,
    channelStopTimeoutMs,
  );
  registerChannelStreamRoutes(server, dependencies.channelStreams);
  registerBroadcastProfileRoutes(
    server,
    dependencies.broadcastProfiles,
    dependencies.channels,
    stopInterrupted,
  );
  registerVideoEncoderRoutes(
    server,
    dependencies.videoEncoder,
    dependencies.channelStreams,
  );
  registerQuickLookRoutes(server, dependencies.quickLook);
  registerAssignmentRoutes(
    server,
    dependencies.assignments,
    dependencies.channels,
    dependencies.schedules,
    dependencies.schedulePreview,
  );
  registerRuleRoutes(
    server,
    dependencies.rules,
    dependencies.channels,
    dependencies.schedules,
  );
  registerBreakSettingsRoutes(
    server,
    dependencies.breakSettings,
    dependencies.channels,
    dependencies.schedules,
  );
  registerBucketRoutes(server, dependencies.buckets, dependencies.schedules);
  registerBumperRoutes(
    server,
    dependencies.buckets,
    dependencies.mediaItems,
    dependencies.schedules,
  );
  registerReservationRoutes(
    server,
    dependencies.reservations,
    dependencies.channels,
    dependencies.schedules,
    dependencies.schedulePreview,
    dependencies.channelRuntime,
  );
  registerMarathonSettingsRoutes(
    server,
    dependencies.assignments,
    dependencies.channels,
    dependencies.schedules,
  );
  registerProgrammingPreviewRoutes(server, dependencies.schedulePreview);
  registerProgrammingRebuildRoutes(
    server,
    dependencies.schedules,
    stopInterrupted,
  );
  registerScheduleRoutes(
    server,
    dependencies.schedules,
    dependencies.schedulePreview,
    dependencies.mediaItems,
  );
  registerPlayoutRoutes(
    server,
    dependencies.playout,
    dependencies.schedules,
    dependencies.channelStreams,
    dependencies.videoEncoder,
  );
  registerPlexRoutes(
    server,
    dependencies.channels,
    dependencies.schedules,
    dependencies.schedulePreview,
    dependencies.mediaItems,
    plex,
  );
}

/** Composes Fastify with injected lifecycle dependencies for production or tests. */
export function buildServer(
  dependencies: ServerDependencies,
  options: BuildServerOptions,
) {
  const {
    corsOrigins = DEFAULT_CORS_ORIGINS,
    channelStopTimeoutMs = DEFAULT_CHANNEL_STOP_TIMEOUT_MS,
    plex,
    onRoute,
    webAppDirectory,
    ...fastifyOptions
  } = options;
  const server = Fastify(fastifyOptions);
  if (onRoute !== undefined) server.addHook("onRoute", onRoute);

  // Scan jobs are cancelled first so every ffprobe child closes, and a
  // committing job finishes, before onClose releases the database. The TMDB
  // refresh stops the same way, finishing a commit already under way, and
  // so do collection maintenance, the purge after a removal, and extending
  // schedules after a lookup. A check for breaks ends with its FFmpeg process
  // and starts over at the next boot. A running encoder check ends with its
  // FFmpeg process, and a running quick look without storing its answer.
  // Channel streams shut down here too: a live stream response never ends on
  // its own, so the server could not finish closing while one is open. Both
  // steps settle before the database closes, even when one fails; a failure
  // is logged, not thrown, so shutdown still completes.
  server.addHook("preClose", async () => {
    // At once, so no preview holds its response, and the close, open.
    dependencies.breakPreviews.shutdown();
    const results = await Promise.allSettled([
      dependencies.scanner.shutdown(),
      dependencies.metadataRefresh.shutdown(),
      dependencies.breakScans.shutdown(),
      dependencies.quickLook.shutdown(),
      dependencies.collectionMaintenance.shutdown(),
      dependencies.catalogRemovals.shutdown(),
      dependencies.channelStreams.shutdown(),
      dependencies.playout.shutdown(),
      dependencies.schedules.shutdown(),
      dependencies.videoEncoder.stop(),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        server.log.error({ err: result.reason }, "Shutdown step failed");
      }
    }
  });

  // Deletes sessions that expired while the server was down, purges removed
  // media whose airing ended meanwhile, then repairs schedules that lapsed,
  // before it serves traffic, and starts the TMDB refresh, a collection
  // maintenance pass, and the checks for breaks left waiting. Each logs
  // failures instead of blocking startup. Only an unreadable setting stops it,
  // since ignoring one could put a chip the owner turned off back on the air,
  // wake drives the owner lets sleep, or end a pause.
  server.addHook("onReady", async () => {
    await dependencies.videoEncoder.load();
    await dependencies.quickLook.load();
    await dependencies.breakScans.load();
    await dependencies.auth.deleteExpiredSessions(server.log);
    await dependencies.catalogRemovals.purge(server.log);
    await applyProgrammingTimezone(dependencies.schedules, server.log);
    await dependencies.schedules.ensureAllEnabled(server.log);
    // Runs in the background, so a slow TMDB never delays startup.
    dependencies.metadataRefresh.checkNow();
    dependencies.breakScans.lookAgain();
    // Converges automatic collections with facts committed while the server
    // was down, or by a pass that failed before it stopped.
    void dependencies.collectionMaintenance.request();
  });

  // Not awaited, so a slow check never delays startup; programs encode in
  // software until it completes.
  server.addHook("onListen", async () => {
    dependencies.videoEncoder.check().catch((err: unknown) => {
      server.log.error({ err }, "Checking the video encoder failed");
    });
    dependencies.quickLook.start();
  });

  server.addHook("onClose", async () => {
    await dependencies.database.close();
  });

  registerRoutes(server, dependencies, corsOrigins, channelStopTimeoutMs, plex);
  if (webAppDirectory !== undefined) {
    registerWebAppRoutes(server, webAppDirectory);
  }

  return server;
}
