// Proves a break scan at full speed leaves a channel on the air alone, on the
// wall clock over real library files, which it only reads. Run it with
// `test:break-scan`, alone on the machine, with BREAK_SCAN_LIBRARY set. Each
// test is one run, so `-t` splits them where the machine is shared.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

import {
  createMediaProber,
  discoverMediaFiles,
  type MediaProbeResult,
} from "@krazitv/media";
import { NodeProcessSpawner } from "@krazitv/process";
import {
  createFfmpegSignalPackager,
  detectCatchUpRate,
  SystemRuntime,
} from "@krazitv/signal";
import { pino } from "pino";
import { afterEach, expect, it } from "vitest";

import { composeBreakScans } from "../../src/break-scan/break-scan-composition.js";
import { composeChannelStreamManager } from "../../src/channels/runtime/channel-stream-composition.js";
import { toSignalLogger } from "../../src/channels/runtime/signal-log.js";
import { parseFfmpegFontFile } from "../../src/config/ffmpeg.js";
import { parseProbeConfig } from "../../src/config/probe.js";
import { CHAPTERS_VERSION } from "../../src/media-items/persistence/media-chapters.js";
import { PlayoutService } from "../../src/playout/playout-service.js";
import { ScheduleService } from "../../src/schedules/schedule-service.js";
import { send } from "../../src/testing/api-requests.js";
import { replaceBucket } from "../../src/testing/bucket-fixtures.js";
import {
  insertTitledItems,
  rootFixture,
} from "../../src/testing/catalog-fixtures.js";
import { channelFixture } from "../../src/testing/channel-fixtures.js";
import { ffmpegPath } from "../../src/testing/real-ffmpeg.js";
import { RecordingSignalPackager } from "../../src/testing/recording-signal-packager.js";
import { seedScheduleScenario } from "../../src/testing/schedule-fixtures.js";
import {
  listenOnLoopback,
  openStreamRequest,
} from "../../src/testing/stream-client.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  startTestServer,
} from "../../src/testing/test-environment.js";

const MINUTE = 60_000;
const RUN_MS = 10 * MINUTE;
/** The first programs end early, so each run crosses three boundaries. */
const SHORT_PROGRAMS = 4;
const SHORT_PROGRAM_MS = 3 * MINUTE;
/** More real files than six checks at once get through in a run. */
const FILES = 160;
/** Files on no disk, so the server's own work is a large library's. */
const LISTED_ONLY = 20_000;
/** The ceiling `packages/signal/integration/real-ffmpeg.ts` holds delivery to. */
const DELIVERY_GAP_CEILING_MS = 700;
/** Spec 0006's ceiling on how far the picture may fall behind the schedule. */
const DRIFT_CEILING_MS = 2_000;
/** Long enough for a scan to be under way everywhere when the viewer tunes. */
const TUNED_AFTER_MS = 30_000;
/** The media before its offset a first viewer joins with (ADR 0018). */
const JOIN_BACKLOG_MS = 10_000;
/** The first viewer's burst is over by then, and FFmpeg paces what follows. */
const SETTLED_MS = 5_000;

type LibraryFile = MediaProbeResult & { path: string };

const probe = parseProbeConfig(process.env);
const log = pino({ level: "warn" });

afterEach(cleanUpTestEnvironment, MINUTE);

/**
 * Probes files spread over the library until there are enough long ones, the
 * same for the same library. Those aired and checked first are its largest
 * 1080p ones for their length, which ask the most of the drive.
 */
async function pickFiles(library: string): Promise<LibraryFile[]> {
  const prober = createMediaProber({ ...probe, ffmpegPath });
  const hash = (path: string) =>
    createHash("sha256").update(path).digest("hex");
  const paths = (await discoverMediaFiles(library))
    .map(({ path }) => ({ path, key: hash(path) }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  const files: LibraryFile[] = [];
  while (files.length < FILES && paths.length > 0) {
    const probed = await Promise.all(
      paths.splice(0, probe.concurrency).map(async ({ path }) => {
        const facts = await prober.probe(path).catch(() => undefined);
        return facts && { ...facts, path };
      }),
    );
    files.push(
      ...probed.filter(
        (file): file is LibraryFile =>
          file !== undefined &&
          file.hasVideo &&
          file.hasAudio &&
          file.durationMs >= 15 * MINUTE,
      ),
    );
  }
  expect(files.length, "long files in the library").toBeGreaterThanOrEqual(
    FILES,
  );
  const bitRate = ({ fileSize, durationMs }: LibraryFile) =>
    (fileSize ?? 0) / durationMs;
  files.sort((a, b) => bitRate(b) - bitRate(a));
  const isFullHd = ({ video }: LibraryFile) => (video?.height ?? 0) >= 1_000;
  return [
    ...files.filter(isFullHd),
    ...files.filter((file) => !isFullHd(file)),
  ];
}

/** Starts the production composition over the files, on a temporary database. */
async function startChannel(library: string, files: readonly LibraryFile[]) {
  const runtime = new SystemRuntime();
  const logger = toSignalLogger(log);
  const packager = new RecordingSignalPackager(
    createFfmpegSignalPackager({
      logger,
      timers: runtime,
      clock: runtime,
      ffmpegPath,
      hasCatchUpRate: await detectCatchUpRate({
        spawner: new NodeProcessSpawner(),
        timers: runtime,
        logger,
        ffmpegPath,
      }),
      offAirFontFile: parseFfmpegFontFile(process.env, process.platform),
    }),
  );
  const { server, db, dependencies } = await startTestServer({
    seed: async (db) => {
      const { itemIds } = await seedScheduleScenario(db, {
        items: files.map((file, index) => ({
          path: file.path,
          durationMs:
            index < SHORT_PROGRAMS ? SHORT_PROGRAM_MS : file.durationMs,
          hasAudio: file.hasAudio,
          sourceFacts: file,
        })),
        source: "chronological",
      });
      await db
        .updateTable("media_roots")
        .set({ path: library, path_key: library })
        .where("id", "=", rootFixture.id ?? "")
        .execute();
      for (const [index, id] of itemIds.entries()) {
        const file = files[index];
        await db
          .updateTable("media_items")
          .set({
            probed_file_size: file?.fileSize,
            probed_file_modified_at: file?.fileModifiedAt,
            chapters_version: CHAPTERS_VERSION,
          })
          .where("id", "=", id)
          .execute();
      }
      await insertTitledItems(
        db,
        Array.from({ length: LISTED_ONLY }, (_, index) => `listed-${index}`),
      );
    },
    overrides: (db, defaults) => {
      const schedules = new ScheduleService(db);
      const playout = new PlayoutService(db, schedules);
      const channelStreams = composeChannelStreamManager({
        db,
        playout,
        channels: defaults.channels,
        log,
        programmingTimezone: "UTC",
        packager,
        runtime,
        onWorkerStarting: () => breaks.breakScans.giveWay(),
      });
      const breaks = composeBreakScans({
        db,
        mediaItems: defaults.mediaItems,
        log,
        runtime,
        ffmpegPath,
        probe,
        isScanning: () => false,
        isOnAir: () => channelStreams.hasWorkers(),
      });
      return {
        schedules,
        playout,
        channelStreams,
        channelRuntime: channelStreams,
        ...breaks,
      };
    },
  });
  const baseUrl = await listenOnLoopback(server);
  const entries = await db
    .selectFrom("schedule_entries")
    .select(["starts_at", "ends_at"])
    .orderBy("sequence_number")
    .limit(SHORT_PROGRAMS)
    .execute();
  const boundaries = entries.map(({ ends_at }) => ends_at);
  return {
    server,
    db,
    baseUrl,
    packager,
    startedAt: entries[0]?.starts_at ?? 0,
    boundaries,
    breakScans: dependencies.breakScans,
  };
}

type Channel = Awaited<ReturnType<typeof startChannel>>;

/**
 * Does what makes the most work for the server: the channel gets commercials,
 * the owner asks for the whole library, and Break Finder stays open, reading
 * its progress and its first list every second. Returns how to close it.
 */
async function scanAtFullSpeed({ server, db, breakScans }: Channel) {
  await replaceBucket(db, channelFixture.id, "commercial", [
    { source: { kind: "media_item", mediaItemId: "listed-0" }, hours: null },
  ]);
  breakScans.lookAgain();
  const asked = await send(server, "POST", "/break-scan/requests", {
    kind: "library",
    includesChapterMarks: true,
  });
  expect(asked.status, "whole library asked for").toBe(202);
  let isOpen = true;
  const readEverySecond = async (path: string) => {
    while (isOpen) {
      const { status } = await send(server, "GET", path);
      expect(status, path).toBe(200);
      await sleep(1_000);
    }
  };
  const reading = Promise.all([
    readEverySecond("/break-scan"),
    readEverySecond("/break-scan/files?list=checking&q=&limit=50&offset=0"),
  ]);
  return async () => {
    isOpen = false;
    await reading;
  };
}

/**
 * Makes one half-minute preview after another from files the scan has not
 * reached, as an owner looking through breaks does. Returns how to stop, which
 * tells how long each took.
 */
function makePreviews({ server, db }: Channel, files: readonly LibraryFile[]) {
  let isWanted = true;
  const tookMs: number[] = [];
  const making = (async () => {
    // The second half only: the first files are listed as shorter than they are.
    for (let made = 0; isWanted; made += 1) {
      const file = files[FILES / 2 + (made % (FILES / 2))];
      if (file === undefined) throw new Error("No file to preview");
      const { id } = await db
        .selectFrom("media_items")
        .select("id")
        .where("path", "=", file.path)
        .executeTakeFirstOrThrow();
      const askedAt = Date.now();
      const { statusCode } = await server.inject(
        `/media-items/${id}/break-previews/clip?fromMs=${5 * MINUTE}&lengthMs=30000`,
      );
      expect(statusCode, `preview of ${file.path}`).toBe(200);
      tookMs.push(Date.now() - askedAt);
    }
  })();
  // Reported when it stops; until then a failure must not end the run.
  making.catch(() => {});
  return async () => {
    isWanted = false;
    await making;
    return tookMs;
  };
}

/** Watches one channel for ten minutes, beside a scan and previews or alone. */
async function watch(isScanned: boolean) {
  const library = process.env.BREAK_SCAN_LIBRARY;
  if (!library) {
    throw new Error("Set BREAK_SCAN_LIBRARY to a folder of real shows");
  }
  const files = await pickFiles(library);
  const channel = await startChannel(library, files);
  const { baseUrl, boundaries, breakScans, db, packager, startedAt } = channel;
  const closeBreakFinder = isScanned
    ? await scanAtFullSpeed(channel)
    : undefined;
  await sleep(startedAt + TUNED_AFTER_MS - Date.now());
  const checksBefore = breakScans.progress().running.size;
  const requestedAt = Date.now();
  const { request, response } = await openStreamRequest(
    `${baseUrl}/channels/${channelFixture.id}/stream`,
  );
  const tunedAt = Date.now();
  const checksTuned = breakScans.progress().running.size;
  expect(response.statusCode, "stream status").toBe(200);
  const capturePath = join(await createTemporaryDirectory(), "capture.ts");
  const capture = createWriteStream(capturePath);
  const arrivals: number[] = [];
  response.on("data", (chunk: Buffer) => {
    arrivals.push(Date.now());
    capture.write(chunk);
  });
  const stopPreviews = isScanned ? makePreviews(channel, files) : undefined;
  const holds = monitorEventLoopDelay({ resolution: 10 });
  holds.enable();
  await sleep(startedAt + TUNED_AFTER_MS + RUN_MS - Date.now());
  const endedAt = Date.now();
  holds.disable();
  const previewsTookMs = await stopPreviews?.();
  await closeBreakFinder?.();
  const checksAfter = breakScans.progress().running.size;
  const checked = await db
    .selectFrom("media_break_scans")
    .select("media_item_id")
    .execute();
  expect(response.closed, "viewer cut off").toBe(false);
  request.destroy();
  capture.end();
  await once(capture, "finish");

  const pauses = deliveryPauses(
    [...arrivals, endedAt],
    boundaries,
    tunedAt + SETTLED_MS,
  );
  const joined = packager.sessions[0]?.initialItem;
  const joinedAt = joined?.kind === "program" ? joined.mediaOffsetMs : 0;
  const expectedVideoMs =
    endedAt - startedAt - Math.max(0, joinedAt - JOIN_BACKLOG_MS);
  const result = {
    tuneMs: tunedAt - requestedAt,
    longestPauseMs: Math.max(...pauses.map(({ ms }) => ms)),
    longestPauses: pauses
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 6)
      .map(
        ({ ms, at }) => `${ms} ms at ${Math.round((at - startedAt) / 1_000)} s`,
      ),
    boundariesLateMs: packager.sessions[0]?.commits.map(
      ({ committedAt }, index) => committedAt - (boundaries[index] ?? 0),
    ),
    videoOffScheduleMs: (await videoMs(capturePath)) - expectedVideoMs,
    longestServerHoldMs: Math.round(holds.max / 1e6),
    checksRunning: `${checksBefore} before the tune, ${checksTuned} after it, ${checksAfter} at the end`,
    checksTuned,
    isScannedThroughout: checksBefore > 0 && checksAfter > 0,
    filesChecked: checked.length,
    previewsMade: previewsTookMs?.length ?? 0,
    slowestPreviewMs: Math.max(0, ...(previewsTookMs ?? [])),
    load: loadavg().map((load) => load.toFixed(1)),
  };
  console.log(isScanned ? "With a scan" : "Without a scan", result);
  await cleanUpTestEnvironment();
  return result;
}

/**
 * How long each chunk kept the viewer waiting. A program read ahead of its
 * airtime ends its output early, so one that waited across a boundary counts
 * from there: the viewer already holds the media before it (ADR 0018).
 */
function deliveryPauses(
  arrivals: readonly number[],
  boundaries: readonly number[],
  from: number,
): { ms: number; at: number }[] {
  return arrivals.flatMap((at, index) => {
    const before = arrivals[index - 1];
    if (before === undefined || before < from) return [];
    const crossed = boundaries.findLast((end) => end > before && end <= at);
    return [{ ms: at - (crossed ?? before), at }];
  });
}

/** Reads how much picture a capture holds, from its timestamps alone. */
async function videoMs(path: string): Promise<number> {
  const { stdout } = await promisify(execFile)(
    probe.ffprobePath,
    [
      ...["-v", "error", "-select_streams", "v:0"],
      ...["-show_entries", "packet=pts_time", "-of", "csv=p=0", path],
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  let first = Infinity;
  let last = -Infinity;
  for (const line of stdout.split("\n")) {
    const seconds = Number.parseFloat(line);
    if (Number.isNaN(seconds)) continue;
    first = Math.min(first, seconds);
    last = Math.max(last, seconds);
  }
  return Math.round((last - first) * 1_000);
}

/** Holds a run to what a viewer may notice. */
function expectSteady({
  longestPauseMs,
  videoOffScheduleMs,
}: Awaited<ReturnType<typeof watch>>) {
  expect(longestPauseMs).toBeLessThan(DELIVERY_GAP_CEILING_MS);
  // Ahead is only what FFmpeg read early.
  expect(videoOffScheduleMs).toBeGreaterThan(-DRIFT_CEILING_MS);
}

it(
  "delivers a channel without a long pause when nothing else runs",
  async () => {
    expectSteady(await watch(false));
  },
  30 * MINUTE,
);

it(
  "delivers a channel without a long pause beside a break scan at full speed and break previews",
  async () => {
    const beside = await watch(true);

    // Otherwise the run proves nothing.
    expect(beside.isScannedThroughout, "files left to check").toBe(true);
    expect(beside.checksTuned, "checks left running").toBeLessThanOrEqual(2);
    expect(beside.previewsMade, "previews made").toBeGreaterThan(0);
    expectSteady(beside);
  },
  30 * MINUTE,
);
