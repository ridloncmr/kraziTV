// A break scan service over a seeded database, for tests only; production code
// must never import this module.
import {
  BreakDetectionError,
  type BreakDetection,
  type ChapterMark,
  type FileState,
} from "@krazitv/media";
import { expect, vi } from "vitest";

import { BreakScanService } from "../break-scan/break-scan-service.js";
import { BreakScanRepository } from "../break-scan/persistence/break-scan-repository.js";
import { CHAPTERS_VERSION } from "../media-items/persistence/media-chapters.js";
import {
  FIXTURE_TIME,
  rootFixture,
  titledItemFixture,
} from "./catalog-fixtures.js";
import { ControlledBreakDetector } from "./controlled-break-detector.js";
import { manualClock } from "./manual-clock.js";
import { ManualTimers } from "./manual-timers.js";
import { recordingLog } from "./recording-log.js";
import { openTestDatabase } from "./test-environment.js";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const FADE = { instantMs: 20 * MINUTE, blackMs: 600, silenceMs: 900 };
const LONE_SILENCE = { instantMs: 30 * MINUTE, blackMs: 0, silenceMs: 700 };
export const SILENCE_BY_MARK = {
  instantMs: 40 * MINUTE + 2_000,
  blackMs: 0,
  silenceMs: 500,
};
export const MARK = { startMs: 40 * MINUTE, title: "Act Two" };
/** Chapter marks enough for a fixture item to be left unchecked. */
export const TWO_MARKS = [MARK, { startMs: 80 * MINUTE, title: "Act Three" }];
/** How long a media root that cannot be read is left alone. */
export const REST_MS = 10 * MINUTE;
/** What the disk says of a file it does not have. */
export const GONE: FileState["stamp"] = {
  fileSize: null,
  fileModifiedAt: null,
};
/** What a check that FFmpeg gave up on rejects with. */
export const failure = () =>
  new BreakDetectionError("FFmpeg exited with code 1");
export const FOUND: BreakDetection = {
  candidates: [FADE, LONE_SILENCE, SILENCE_BY_MARK],
  loudnessLufs: -23.5,
  tookMs: 19_000,
};

/**
 * Starts a break scan service over cataloged items "a" and "b", whose chapters
 * no scan has read, with a detector the test settles, and a scan and a channel
 * on the air it holds. One file is checked at a time and no channel has
 * commercials, unless given.
 */
export async function setUpBreakScans({
  maxRunning = 1,
  channelIds = [],
}: { maxRunning?: number; channelIds?: readonly string[] } = {}) {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db
    .insertInto("media_items")
    .values(
      ["a", "b"].map((id) =>
        titledItemFixture(id, {
          probed_file_size: 700,
          probed_file_modified_at: 1_600,
        }),
      ),
    )
    .execute();
  const detector = new ControlledBreakDetector();
  const clock = manualClock(FIXTURE_TIME);
  const timers = new ManualTimers();
  const log = recordingLog();
  const scan = { running: false };
  const air = { hasWorkers: false };
  const breaks = new BreakScanRepository(db);
  /** Boots a service on this database; a second one stands for a restart. */
  const boot = (over = detector) =>
    new BreakScanService({
      breaks,
      detect: over.detect,
      measureLoudness: over.measureLoudness,
      readChapters: over.readChapters,
      readState: over.readState,
      assertListed: over.assertListed,
      channelsWithCommercials: async () => channelIds,
      maxRunning,
      isOnAir: () => air.hasWorkers,
      isScanning: () => scan.running,
      now: clock.now,
      timers,
      log,
    });
  const service = boot();
  /** Waits for the nth check of the test, counted from 1, to start. */
  const started = (count: number) =>
    vi.waitFor(() => {
      expect(detector.started).toHaveLength(count);
      return detector.started[count - 1];
    });
  /** Waits until an item has no check waiting or under way, and reads it. */
  const settled = (id: string) =>
    vi.waitFor(async () => {
      const breaks = await service.read(id);
      expect(breaks?.request).toBeNull();
      return breaks;
    });
  const readChapters = async (id: string, marks: ChapterMark[]) => {
    await db
      .updateTable("media_items")
      .set({ chapters_version: CHAPTERS_VERSION })
      .where("id", "=", id)
      .execute();
    for (const [position, { startMs, title }] of marks.entries()) {
      await db
        .insertInto("media_chapters")
        .values({ media_item_id: id, position, start_ms: startMs, title })
        .execute();
    }
  };
  /** Stands for a scan that catalogs a new version of "a", already on disk. */
  const catalogNewVersion = () =>
    db
      .updateTable("media_items")
      .set({ probed_file_size: 900, probed_file_modified_at: 2_600 })
      .where("id", "=", "a")
      .execute();
  const candidates = () =>
    db
      .selectFrom("media_break_candidates")
      .select(["media_item_id", "instant_ms"])
      .orderBy("media_item_id")
      .orderBy("position")
      .execute();
  const scanRows = () =>
    db.selectFrom("media_break_scans").selectAll().execute();
  return {
    db,
    detector,
    clock,
    timers,
    log,
    scan,
    air,
    breaks,
    service,
    boot,
    started,
    settled,
    readChapters,
    catalogNewVersion,
    candidates,
    scanRows,
  };
}
