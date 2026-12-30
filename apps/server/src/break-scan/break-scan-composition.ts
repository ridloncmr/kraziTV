import { availableParallelism } from "node:os";

import {
  assertStillListed,
  BreakPreviewer,
  detectBreaks,
  detectSilences,
  readChapters,
  readFileState,
} from "@krazitv/media";
import { NodeProcessSpawner } from "@krazitv/process";
import type { Clock, TimerScheduler } from "@krazitv/signal";
import type { FastifyBaseLogger } from "fastify";
import type { Kysely } from "kysely";

import { findChannelsWithCommercials } from "../channel-buckets/persistence/find-channels-with-commercials.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import type { MediaItemRepository } from "../media-items/persistence/media-item-repository.js";
import { BreakScanService } from "./break-scan-service.js";
import { BreakScanOverview } from "./overview/break-scan-overview.js";
import { BreakScanRepository } from "./persistence/break-scan-repository.js";

interface BreakScanCompositionOptions {
  db: Kysely<DatabaseSchema>;
  mediaItems: MediaItemRepository;
  log: FastifyBaseLogger;
  runtime: Clock & TimerScheduler;
  ffmpegPath: string;
  probe: { ffprobePath: string; timeoutMs: number };
  /** Whether a catalog scan of any root is running, which no check starts beside. */
  isScanning: () => boolean;
  /** Whether any channel stream worker is active, which slows the checks. */
  isOnAir: () => boolean;
}

/**
 * Builds the checks for breaks, what reports on them, and the previews. All run
 * at low priority, so they give way to channels and everything else.
 */
export function composeBreakScans({
  db,
  mediaItems,
  log,
  runtime,
  ffmpegPath,
  probe,
  isScanning,
  isOnAir,
}: BreakScanCompositionOptions): {
  breakScans: BreakScanService;
  breakOverview: BreakScanOverview;
  breakPreviews: BreakPreviewer;
} {
  const onFailure = (err: unknown) =>
    log.warn({ err }, "Could not lower the priority of FFmpeg or ffprobe");
  const spawner = new NodeProcessSpawner({ lowPriority: { onFailure } });
  // Only what a check decodes, clips' loudness included: an owner waits for a
  // preview, and reading chapters or asking FFmpeg for its version has a short
  // time limit, so none of these may wait for a busy drive to rest.
  const decoding = {
    ffmpegPath,
    spawner: new NodeProcessSpawner({
      lowPriority: { onFailure, yieldsDrive: true },
    }),
    versionSpawner: spawner,
  };
  const now = () => runtime.now();
  const breakScans = new BreakScanService({
    breaks: new BreakScanRepository(db),
    detect: (path, facts, stop, onRunFailed) =>
      detectBreaks(path, facts, { ...decoding, onRunFailed }, stop),
    measureLoudness: (path, facts, stop, onRunFailed) =>
      detectSilences(path, facts, { ...decoding, onRunFailed }, stop),
    readChapters: (path, signal) =>
      readChapters(path, { ...probe, spawner }, signal),
    readState: readFileState,
    assertListed: assertStillListed,
    channelsWithCommercials: () => findChannelsWithCommercials(db),
    maxRunning: Math.max(1, Math.floor(availableParallelism() / 2)),
    isScanning,
    isOnAir,
    timers: runtime,
    now,
    log,
  });
  return {
    breakScans,
    breakOverview: new BreakScanOverview({ db, breakScans, mediaItems, now }),
    breakPreviews: new BreakPreviewer({ ffmpegPath, spawner }),
  };
}
