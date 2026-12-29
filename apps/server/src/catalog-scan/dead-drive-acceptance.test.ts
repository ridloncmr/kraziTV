// Scans, looks, and the folder picker over drives that stop answering, over HTTP, with calls
// that really block Node's file threads. Whatever stops, the server keeps one.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createMediaProber } from "@krazitv/media";
import { afterEach, describe, expect, it, vi } from "vitest";

import { findStoredDetections } from "../media-items/persistence/stored-detections.js";
import { QuickLookService } from "../quick-look/quick-look-service.js";
import { send, signIn, waitForScan } from "../testing/api-requests.js";
import { BlockedDrive } from "../testing/blocked-drive.js";
import { FIXTURE_TIME, rootFixture } from "../testing/catalog-fixtures.js";
import { idleBreakScans } from "../testing/idle-break-scans.js";
import { IdleMetadataRefresh } from "../testing/idle-metadata-refresh.js";
import { ManualTimers } from "../testing/manual-timers.js";
import { RecordingCollectionMaintenance } from "../testing/recording-collection-maintenance.js";
import { recordingLog } from "../testing/recording-log.js";
import { withoutTmdbKey } from "../testing/scan-metadata.js";
import { settleWithin } from "../testing/settle-within.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  startTestServer,
} from "../testing/test-environment.js";
import {
  WEB_APP_INDEX,
  writeWebAppFixture,
} from "../testing/web-app-fixture.js";
import { findNewFiles } from "./new-files/find-new-files.js";
import { SavedProbeRepository } from "./progress/saved-probe-repository.js";
import { CatalogScanner } from "./scanner/catalog-scanner.js";
import { CatalogScanWriter } from "./writer/catalog-scan-writer.js";

const MINUTE = 60_000;
/** Every thread Node reads files on but the one the server needs. */
const LIMIT = 3;

type FileCall = "stat" | "lstat" | "readdir";

/** What a call on a path waits for before it reaches the real file system. */
const drive = vi.hoisted(() => ({
  before: undefined as
    ((call: FileCall, path: string) => Promise<void>) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const blockable =
    <T>(call: FileCall, make: (path: string) => Promise<T>) =>
    async (path: string) => {
      await drive.before?.(call, path);
      return make(path);
    };
  return {
    ...real,
    stat: blockable("stat", (path) => real.stat(path)),
    lstat: blockable("lstat", (path) => real.lstat(path)),
    readdir: blockable("readdir", (path) => real.readdir(path)),
  };
});

let blocked: BlockedDrive | undefined;

afterEach(async () => {
  drive.before = undefined;
  // Held threads would keep the clean-up, and this process, from finishing.
  await blocked?.answer();
  blocked = undefined;
  await cleanUpTestEnvironment();
});

/**
 * Starts a server over scanned roots of six files each, whose IDs are their
 * folders' names, with the real listing, prober, scanner, and look.
 */
async function setup(roots: string[], probeTimeoutMs = 30_000) {
  const workspace = await createTemporaryDirectory();
  const folder = (root: string) => join(workspace, root);
  for (const root of roots) {
    await mkdir(folder(root));
    for (let index = 0; index < 6; index += 1) {
      await writeFile(join(folder(root), `${index}.mkv`), "not really media");
    }
  }
  const timers = new ManualTimers();
  const { server } = await startTestServer({
    webAppDirectory: await writeWebAppFixture(),
    seed: async (db) => {
      await db
        .insertInto("media_roots")
        .values(
          roots.map((root) => ({
            ...rootFixture,
            id: root,
            path: folder(root),
            path_key: folder(root),
            last_scanned_at: FIXTURE_TIME,
          })),
        )
        .execute();
    },
    overrides: (db, { mediaRoots, schedules, catalogRemovals }) => {
      const quickLook = new QuickLookService({
        db,
        roots: mediaRoots,
        findNewFiles: (root, options) => findNewFiles(root, { db, ...options }),
        isScanning: (rootId): boolean => scanner.isScanning(rootId),
        timers,
        now: Date.now,
        log: recordingLog(),
      });
      const scanner = new CatalogScanner({
        roots: mediaRoots,
        prober: createMediaProber({
          // Fails every file whose state it is given, without reading it.
          ffprobePath: "false",
          ffmpegPath: "false",
          timeoutMs: probeTimeoutMs,
        }),
        findNewFiles: (root, options) => findNewFiles(root, { db, ...options }),
        findStoredDetections: (rootId) => findStoredDetections(db, rootId),
        savedProbes: new SavedProbeRepository(db),
        writer: new CatalogScanWriter(db),
        schedules,
        removals: catalogRemovals,
        breakScans: idleBreakScans,
        metadataRefresh: new IdleMetadataRefresh(),
        quickLook,
        collections: new RecordingCollectionMaintenance(),
        metadata: withoutTmdbKey(),
        log: recordingLog(),
      });
      return { quickLook, scanner };
    },
  });
  await server.listen({ host: "127.0.0.1", port: 0 });

  const threads = new BlockedDrive(workspace);
  blocked = threads;
  return {
    server,
    timers,
    threads,
    pathOf: folder,
    /** Every root stops answering, at once or once its files are listed. */
    drivesDie: (when: "at once" | "once listed") => {
      drive.before = async (call, path) => {
        const isRead = call === "stat" && path.endsWith(".mkv");
        const isMedia = roots.some((root) => path.startsWith(folder(root)));
        if (isRead || (isMedia && when === "at once")) await threads.hold();
      };
    },
    startScan: async (root: string, kind: "scan" | "new_files") => {
      const { status } = await send(
        server,
        "POST",
        `/media-roots/${root}/scan`,
        { kind },
      );
      expect(status).toBe(202);
    },
    cancelScan: async (root: string) => {
      await send(server, "DELETE", `/media-roots/${root}/scan`);
      await expect(waitForScan(server, root)).resolves.toMatchObject({
        phase: "cancelled",
      });
    },
    phaseOf: async (root: string) => {
      const { body } = await send(server, "GET", `/media-roots/${root}/scan`);
      return (body as { phase: string }).phase;
    },
    /** Hashing a password takes a file thread, so a full pool never answers. */
    expectLogonWorks: async () => {
      // Longer than a queued call takes to start on a free thread.
      await new Promise((resolve) => setTimeout(resolve, 50));
      await settleWithin(signIn(server), 10_000, "Setting up the account");
      expect(threads.maxHeld).toBe(LIMIT);
    },
    /** The page is read from disk each time, which takes a file thread too. */
    expectPageLoads: async () => {
      const page = await settleWithin(
        server.inject({ url: "/" }).then(({ body }) => body),
        10_000,
        "Reading the page",
      );
      expect(page).toBe(WEB_APP_INDEX);
    },
  };
}

// Windows has no FIFO to block a call with.
describe.skipIf(process.platform === "win32")("dead drives", () => {
  it.each(["new_files", "scan"] as const)(
    "leaves the server a file thread however often a %s is cancelled",
    async (kind) => {
      const app = await setup(["dead"]);
      app.drivesDie("once listed");
      await app.startScan("dead", kind);
      await vi.waitFor(() => expect(app.threads.held).toBe(LIMIT));
      await app.cancelScan("dead");

      for (let again = 0; again < 2; again += 1) {
        await app.startScan("dead", kind);
        // It waits for a place to list the root in, and can still be cancelled.
        await new Promise((resolve) => setTimeout(resolve, 20));
        await expect(app.phaseOf("dead")).resolves.toBe("discovering");
        await app.cancelScan("dead");
      }

      await app.expectLogonWorks();
    },
  );

  it("leaves the server a file thread while a full scan's probes time out", async () => {
    const app = await setup(["dead"], 300);
    app.drivesDie("once listed");

    await app.startScan("dead", "scan");

    await expect(waitForScan(app.server, "dead")).resolves.toMatchObject({
      phase: "completed",
      probeFailedCount: 6,
    });
    expect(app.threads.held).toBe(LIMIT);
    await app.expectLogonWorks();
  });

  it("leaves the server a file thread while two looks and a scan are unanswered", async () => {
    const app = await setup(["a", "b", "c"]);
    app.drivesDie("at once");

    app.timers.fire(5 * MINUTE);
    for (const held of [1, 2]) {
      await vi.waitFor(() => expect(app.threads.held).toBe(held));
      app.timers.fire(10 * MINUTE);
    }
    await app.startScan("c", "scan");
    await vi.waitFor(() => expect(app.threads.held).toBe(LIMIT));

    await app.expectLogonWorks();
  });

  it("leaves the server a file thread when the folder picker opens on a dead drive", async () => {
    const app = await setup(["dead"]);
    app.drivesDie("once listed");
    await app.startScan("dead", "new_files");
    await vi.waitFor(() => expect(app.threads.held).toBe(LIMIT));
    await app.cancelScan("dead");
    app.drivesDie("at once");
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const waits = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() => timeout(100));

    const folders = await send(
      app.server,
      "GET",
      `/media-roots/folders?${new URLSearchParams({ path: app.pathOf("dead") })}`,
    );

    expect(waits).toHaveBeenCalledWith(10_000);
    waits.mockRestore();
    expect(folders).toMatchObject({
      status: 503,
      body: {
        error: {
          code: "folder_no_answer",
          message:
            "The drive did not answer in time. Check that your network and external drives are connected, then try again.",
        },
      },
    });
    await app.expectLogonWorks();
    await app.expectPageLoads();
  });

  it("scans again once the drive answers", async () => {
    const app = await setup(["dead"]);
    app.drivesDie("once listed");
    await app.startScan("dead", "new_files");
    await vi.waitFor(() => expect(app.threads.held).toBe(LIMIT));
    await app.cancelScan("dead");
    await app.startScan("dead", "scan");

    drive.before = undefined;
    await app.threads.answer();

    await expect(waitForScan(app.server, "dead")).resolves.toMatchObject({
      phase: "completed",
      discoveredCount: 6,
    });
  });
});
