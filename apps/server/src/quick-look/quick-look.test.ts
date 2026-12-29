// Spec 0013: the daily look over HTTP, a real temporary SQLite file, and real
// media folders. Only ffprobe, the timers, and the clock are replaced.
import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { readFileState } from "@krazitv/media";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  findNewFiles,
  type FindNewFilesOptions,
} from "../catalog-scan/new-files/find-new-files.js";
import { SavedProbeRepository } from "../catalog-scan/progress/saved-probe-repository.js";
import { CatalogScanner } from "../catalog-scan/scanner/catalog-scanner.js";
import { CatalogScanWriter } from "../catalog-scan/writer/catalog-scan-writer.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { findStoredDetections } from "../media-items/persistence/stored-detections.js";
import { send, waitForScan } from "../testing/api-requests.js";
import {
  FIXTURE_TIME,
  itemFixtureAt,
  rootFixture,
} from "../testing/catalog-fixtures.js";
import { ControlledProber } from "../testing/controlled-prober.js";
import { PROBE_RESULT } from "../testing/discovery-fixtures.js";
import { idleBreakScans } from "../testing/idle-break-scans.js";
import { IdleMetadataRefresh } from "../testing/idle-metadata-refresh.js";
import { manualClock } from "../testing/manual-clock.js";
import { ManualTimers } from "../testing/manual-timers.js";
import { RecordingCollectionMaintenance } from "../testing/recording-collection-maintenance.js";
import { countQueries } from "../testing/query-counter.js";
import { recordingLog } from "../testing/recording-log.js";
import { withoutTmdbKey } from "../testing/scan-metadata.js";
import { settleWithin } from "../testing/settle-within.js";
import { createBarrier } from "../testing/test-barrier.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  openTestDatabase,
  startTestServer,
} from "../testing/test-environment.js";
import { QuickLookService } from "./quick-look-service.js";

const URL = "/settings/quick-look";
const MINUTE = 60_000;
const FIRST_LOOK = 5 * MINUTE;
const DAY = 24 * 60 * MINUTE;
const ROOT_LIMIT = 10 * MINUTE;
const NEVER = new Promise<never>(() => {});

type FindNewFiles = ConstructorParameters<
  typeof QuickLookService
>[0]["findNewFiles"];

afterEach(cleanUpTestEnvironment);

/** Creates empty media folders and the workspace that holds them. */
async function makeFolders(...names: string[]) {
  const workspace = await createTemporaryDirectory();
  for (const name of names) await mkdir(join(workspace, name));
  return {
    dataDirectory: join(workspace, "data"),
    folder: (name: string) => join(workspace, name),
    addFile: (name: string, file: string) =>
      writeFile(join(workspace, name, file), "not really media"),
  };
}

/** Rows for already scanned roots, whose IDs are their folders' names. */
function rootRows(folders: Awaited<ReturnType<typeof makeFolders>>) {
  return (...names: string[]) =>
    names.map((name) => ({
      ...rootFixture,
      id: name,
      path: folders.folder(name),
      path_key: folders.folder(name),
      last_scanned_at: FIXTURE_TIME,
    }));
}

/**
 * Starts a listening server over the given scanned roots. `beforeListing`
 * runs before each look reads its root, so a test can hold or fail it, and
 * `own` replaces a look's own file calls, or its database connection.
 */
async function startServer(
  folders: Awaited<ReturnType<typeof makeFolders>>,
  roots: string[],
  beforeListing: (rootId: string) => Promise<void> = async () => {},
  own: Pick<FindNewFilesOptions, "discover" | "readState"> & {
    db?: Kysely<DatabaseSchema>;
  } = {},
) {
  const { db: ownDb, ...reads } = own;
  const prober = new ControlledProber();
  const timers = new ManualTimers();
  // An hour ahead of the files a test writes, so none may still be copying.
  const clock = manualClock(Date.now() + 60 * MINUTE);
  const log = recordingLog();
  const looked: string[] = [];
  let service!: QuickLookService;
  const { server, db } = await startTestServer({
    dataDirectory: folders.dataDirectory,
    seed: async (db) => {
      if (roots.length === 0) return;
      await db
        .insertInto("media_roots")
        .values(rootRows(folders)(...roots))
        .execute();
    },
    overrides: (db, { mediaRoots, schedules, catalogRemovals }) => {
      const find: FindNewFiles = async (root, options) => {
        looked.push(root.id);
        await beforeListing(root.id);
        return findNewFiles(root, { db, ...options, ...reads });
      };
      const quickLook = new QuickLookService({
        db: ownDb ?? db,
        roots: mediaRoots,
        findNewFiles: find,
        isScanning: (rootId): boolean => scanner.isScanning(rootId),
        timers,
        now: clock.now,
        log,
      });
      service = quickLook;
      const scanner = new CatalogScanner({
        roots: mediaRoots,
        prober,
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
        now: clock.now,
      });
      return { quickLook, scanner };
    },
  });
  await server.listen({ host: "127.0.0.1", port: 0 });

  /** Waits for the running pass to end, as the web app will, by reading. */
  const passEnds = () =>
    vi.waitFor(async () => {
      const { body } = await send(server, "GET", URL);
      expect(body).toMatchObject({ looking: false });
    });
  return {
    server,
    db,
    prober,
    timers,
    clock,
    looked,
    /** Each skipped root and its reason, in the order they were logged. */
    skips: () =>
      log.lines
        .filter((line) => line.message === "Quick look skipped a media root")
        .map((line) => line.fields as { rootId: string; reason: string }),
    log,
    service,
    passEnds,
    /** Runs the pass waiting on a timer of this delay, to its end. */
    look: async (delayMs: number) => {
      timers.fire(delayMs);
      await passEnds();
    },
    /** Lets the time limit now running pass, once the pass has started it. */
    timeOut: () => vi.waitFor(() => timers.fire(ROOT_LIMIT)),
    /** What `GET /media-roots` says waits on a root. */
    newFiles: async (rootId: string) => {
      const { body } = await send(server, "GET", "/media-roots");
      return (body as { id: string; newFiles: unknown }[]).find(
        (root) => root.id === rootId,
      )?.newFiles;
    },
  };
}

/** Every table a look must leave alone. */
function readCatalog(db: Kysely<DatabaseSchema>) {
  return Promise.all([
    db.selectFrom("media_roots").selectAll().execute(),
    db.selectFrom("media_items").selectAll().execute(),
    db.selectFrom("deleted_media_files").selectAll().execute(),
    db.selectFrom("saved_probes").selectAll().execute(),
  ]);
}

describe("daily look", () => {
  it("looks 5 minutes after the server listens and a day after each pass ends", async () => {
    const folders = await makeFolders("tv");
    const app = await startServer(folders, ["tv"]);

    expect(app.timers.delays).toEqual([FIRST_LOOK]);
    expect(app.looked).toEqual([]);
    await expect(app.newFiles("tv")).resolves.toBeNull();

    await app.look(FIRST_LOOK);
    expect(app.looked).toEqual(["tv"]);
    expect(app.timers.delays).toEqual([DAY]);

    await app.look(DAY);
    expect(app.looked).toEqual(["tv", "tv"]);
    expect(app.timers.delays).toEqual([DAY]);
  });

  it("schedules the next pass only once the running one has ended", async () => {
    const folders = await makeFolders("tv");
    const listing = createBarrier();
    const app = await startServer(folders, ["tv"], () => listing.wait());

    app.timers.fire(FIRST_LOOK);
    await listing.reached;
    expect(app.timers.delays).toEqual([ROOT_LIMIT]);

    listing.release();
    await app.passEnds();
    expect(app.timers.delays).toEqual([DAY]);
  });

  it("counts what was added and changed since the last pass, probing and writing nothing", async () => {
    const folders = await makeFolders("tv");
    await folders.addFile("tv", "Old.mkv");
    const app = await startServer(folders, ["tv"]);
    await app.db
      .insertInto("media_items")
      .values(
        itemFixtureAt("old", join(folders.folder("tv"), "Old.mkv"), {
          media_root_id: "tv",
        }),
      )
      .execute();
    const before = await readCatalog(app.db);

    await app.look(FIRST_LOOK);
    const firstLookAt = new Date(app.clock.now()).toISOString();
    await expect(app.newFiles("tv")).resolves.toEqual({
      newCount: 0,
      changedCount: 0,
      lookedAt: firstLookAt,
    });
    expect(app.prober.started).toEqual([]);
    await expect(readCatalog(app.db)).resolves.toEqual(before);

    await folders.addFile("tv", "Added.mkv");
    await app.db
      .updateTable("media_items")
      .set({ probed_file_size: 1, probed_file_modified_at: 1 })
      .execute();
    app.clock.advance(DAY);
    await app.look(DAY);
    await expect(app.newFiles("tv")).resolves.toEqual({
      newCount: 1,
      changedCount: 1,
      lookedAt: new Date(app.clock.now()).toISOString(),
    });
    expect(app.log.lines.at(-1)).toEqual({
      level: "info",
      fields: { looked: 1, skipped: 0, newCount: 1, changedCount: 1 },
      message: "Quick look finished",
    });
  });
});

describe("files the look leaves out", () => {
  it("waits for a file still being copied until 15 minutes after its last write", async () => {
    const folders = await makeFolders("tv");
    await folders.addFile("tv", "Copying.mkv");
    const app = await startServer(folders, ["tv"]);
    const copying = join(folders.folder("tv"), "Copying.mkv");
    const aMinuteAgo = (app.clock.now() - MINUTE) / 1_000;
    await utimes(copying, aMinuteAgo, aMinuteAgo);

    await app.look(FIRST_LOOK);
    await expect(app.newFiles("tv")).resolves.toMatchObject({ newCount: 0 });

    app.clock.advance(15 * MINUTE);
    await app.look(DAY);
    await expect(app.newFiles("tv")).resolves.toMatchObject({ newCount: 1 });
  });

  it("never reports a file whose probe failed or one the owner deleted", async () => {
    const folders = await makeFolders("tv");
    await folders.addFile("tv", "Broken.mkv");
    await folders.addFile("tv", "Deleted.mkv");
    const app = await startServer(folders, ["tv"]);
    await app.db
      .insertInto("media_items")
      .values([
        itemFixtureAt("broken", join(folders.folder("tv"), "Broken.mkv"), {
          media_root_id: "tv",
          status: "probe_failed",
          probe_error: "unreadable",
        }),
        itemFixtureAt("deleted", join(folders.folder("tv"), "Deleted.mkv"), {
          media_root_id: "tv",
        }),
      ])
      .execute();
    const removal = await send(app.server, "POST", "/catalog-removals", {
      target: { mediaItemIds: ["deleted"] },
    });
    expect(removal.status).toBe(200);

    for (const delay of [FIRST_LOOK, DAY]) {
      await app.look(delay);
      await expect(app.newFiles("tv")).resolves.toMatchObject({
        newCount: 0,
        changedCount: 0,
      });
    }
  });

  it("stops counting a new or changed file as soon as the owner deletes it", async () => {
    const folders = await makeFolders("tv");
    for (const file of ["Changed.mkv", "Back.mkv", "Added.mkv"]) {
      await folders.addFile("tv", file);
    }
    const app = await startServer(folders, ["tv"]);
    await app.db
      .insertInto("media_items")
      .values([
        itemFixtureAt("changed", join(folders.folder("tv"), "Changed.mkv"), {
          media_root_id: "tv",
          probed_file_size: 1,
          probed_file_modified_at: 1,
        }),
        itemFixtureAt("back", join(folders.folder("tv"), "Back.mkv"), {
          media_root_id: "tv",
          status: "missing",
        }),
      ])
      .execute();
    await app.look(FIRST_LOOK);
    await expect(app.newFiles("tv")).resolves.toMatchObject({
      newCount: 2,
      changedCount: 1,
    });

    const removal = await send(app.server, "POST", "/catalog-removals", {
      target: { mediaItemIds: ["changed", "back"] },
    });
    expect(removal.status).toBe(200);

    await expect(app.newFiles("tv")).resolves.toMatchObject({
      newCount: 1,
      changedCount: 0,
    });
  });
});

describe("skipped roots", () => {
  it.each([
    {
      name: "is disabled",
      change: (db: Kysely<DatabaseSchema>) =>
        db
          .updateTable("media_roots")
          .set({ enabled: 0 })
          .where("id", "=", "tv")
          .execute(),
      reason: "disabled",
    },
    {
      name: "has never been scanned",
      change: (db: Kysely<DatabaseSchema>) =>
        db
          .updateTable("media_roots")
          .set({ last_scanned_at: null })
          .where("id", "=", "tv")
          .execute(),
      reason: "never scanned",
    },
    {
      name: "cannot be read",
      change: (_db: Kysely<DatabaseSchema>, folder: string) =>
        rm(folder, { recursive: true }),
      reason: expect.stringContaining("does not exist"),
    },
  ])(
    "keeps the last result of a root that $name, and looks at the rest",
    async ({ change, reason }) => {
      const folders = await makeFolders("tv", "zz");
      await folders.addFile("tv", "Added.mkv");
      const app = await startServer(folders, ["tv", "zz"]);
      await app.look(FIRST_LOOK);
      const last = await app.newFiles("tv");
      expect(last).toMatchObject({ newCount: 1 });

      await change(app.db, folders.folder("tv"));
      await folders.addFile("zz", "Added.mkv");
      app.clock.advance(DAY);
      await app.look(DAY);

      await expect(app.newFiles("tv")).resolves.toEqual(last);
      expect(app.skips()).toEqual([{ rootId: "tv", reason }]);
      await expect(app.newFiles("zz")).resolves.toMatchObject({ newCount: 1 });
    },
  );

  it("keeps the last result of a root that lists no files while the catalog has some, marking nothing missing", async () => {
    const folders = await makeFolders("tv");
    await folders.addFile("tv", "Old.mkv");
    await folders.addFile("tv", "Added.mkv");
    const app = await startServer(folders, ["tv"]);
    await app.db
      .insertInto("media_items")
      .values(
        itemFixtureAt("old", join(folders.folder("tv"), "Old.mkv"), {
          media_root_id: "tv",
        }),
      )
      .execute();
    await app.look(FIRST_LOOK);
    const last = await app.newFiles("tv");
    expect(last).toMatchObject({ newCount: 1 });
    const before = await readCatalog(app.db);

    // An unmounted drive leaves its empty folder behind.
    await rm(folders.folder("tv"), { recursive: true });
    await mkdir(folders.folder("tv"));
    app.clock.advance(DAY);
    await app.look(DAY);

    await expect(app.newFiles("tv")).resolves.toEqual(last);
    expect(app.skips()).toEqual([
      { rootId: "tv", reason: expect.stringContaining("lists no files") },
    ]);
    await expect(readCatalog(app.db)).resolves.toEqual(before);
  });

  it("keeps the last result of a root that is being scanned", async () => {
    const folders = await makeFolders("tv");
    await folders.addFile("tv", "Added.mkv");
    const app = await startServer(folders, ["tv"]);
    await app.look(FIRST_LOOK);
    const last = await app.newFiles("tv");

    await send(app.server, "POST", "/media-roots/tv/scan");
    await app.prober.waitForStarted(1);
    await app.look(DAY);

    expect(app.looked).toEqual(["tv"]);
    expect(app.skips()).toEqual([{ rootId: "tv", reason: "scan running" }]);
    await expect(app.newFiles("tv")).resolves.toEqual(last);
    app.prober.resolveAll(PROBE_RESULT);
    await waitForScan(app.server, "tv");
  });

  it("keeps the last result of a drive unmounted while its files are read", async () => {
    const folders = await makeFolders("tv");
    await folders.addFile("tv", "Added.mkv");
    let unmounted = false;
    const app = await startServer(folders, ["tv"], undefined, {
      readState: async (path, options) => {
        // Its mount folder stays, empty.
        if (unmounted) await rm(path);
        return readFileState(path, options);
      },
    });
    await app.look(FIRST_LOOK);
    const last = await app.newFiles("tv");
    expect(last).toMatchObject({ newCount: 1 });

    unmounted = true;
    app.clock.advance(DAY);
    await app.look(DAY);

    await expect(app.newFiles("tv")).resolves.toEqual(last);
    expect(app.skips()).toEqual([
      { rootId: "tv", reason: expect.stringContaining("Could not read") },
    ]);
  });

  it("gives up on a drive that never answers, and does not ask it again until it does", async () => {
    const folders = await makeFolders("dead", "tv");
    await folders.addFile("dead", "Added.mkv");
    await folders.addFile("tv", "Added.mkv");
    const dead = createBarrier();
    const app = await startServer(folders, ["dead", "tv"], async (rootId) => {
      if (rootId === "dead") await dead.wait();
    });

    app.timers.fire(FIRST_LOOK);
    await dead.reached;
    app.timers.fire(ROOT_LIMIT);
    await app.passEnds();
    await expect(app.newFiles("dead")).resolves.toBeNull();
    await expect(app.newFiles("tv")).resolves.toMatchObject({ newCount: 1 });

    app.timers.fire(DAY);
    await app.timeOut();
    await app.passEnds();
    expect(app.looked).toEqual(["dead", "tv", "tv"]);
    expect(app.skips()).toEqual([
      { rootId: "dead", reason: "did not answer in time" },
      { rootId: "dead", reason: "still not answering" },
    ]);

    dead.release();
    await app.look(DAY);
    await expect(app.newFiles("dead")).resolves.toMatchObject({ newCount: 1 });
  });

  it("holds one read of a drive that dies while sizes are read, however many days pass", async () => {
    const folders = await makeFolders("dead", "tv");
    for (const file of ["A.mkv", "B.mkv", "C.mkv", "D.mkv"]) {
      await folders.addFile("dead", file);
    }
    await folders.addFile("tv", "Added.mkv");
    let held = 0;
    const app = await startServer(folders, ["dead", "tv"], undefined, {
      readState: (path, options) =>
        path.startsWith(folders.folder("dead"))
          ? readFileState(path, {
              ...options,
              stat: () => {
                held += 1;
                return NEVER;
              },
            })
          : readFileState(path, options),
    });

    app.timers.fire(FIRST_LOOK);
    await vi.waitFor(() => expect(held).toBe(1));
    await app.timeOut();
    await app.passEnds();
    for (let day = 1; day <= 4; day += 1) {
      app.clock.advance(DAY);
      app.timers.fire(DAY);
      await app.timeOut();
      await app.passEnds();
      expect(held).toBe(1);
      // The healthy root is still looked at every day.
      await expect(app.newFiles("tv")).resolves.toEqual({
        newCount: 1,
        changedCount: 0,
        lookedAt: new Date(app.clock.now()).toISOString(),
      });
    }
  });

  it("starts no look while two are unanswered, and looks at every root once they answer", async () => {
    const names = ["a", "b", "c", "d"];
    const folders = await makeFolders(...names);
    const drives = createBarrier();
    let held = 0;
    const app = await startServer(folders, names, undefined, {
      discover: async () => {
        held += 1;
        await drives.wait();
        held -= 1;
        return [];
      },
    });

    app.timers.fire(FIRST_LOOK);
    await app.timeOut();
    await app.timeOut();
    await app.passEnds();
    expect(held).toBe(2);
    expect(app.skips()).toEqual([
      { rootId: "a", reason: "did not answer in time" },
      { rootId: "b", reason: "did not answer in time" },
      { rootId: "c", reason: "too many other roots not answering" },
      { rootId: "d", reason: "too many other roots not answering" },
    ]);

    for (let day = 1; day <= 3; day += 1) {
      app.timers.fire(DAY);
      await app.timeOut();
      await app.passEnds();
      expect(held).toBe(2);
    }
    expect(app.looked).toEqual(["a", "b"]);

    drives.release();
    await app.look(DAY);
    expect(app.looked).toEqual(["a", "b", ...names]);
    expect(held).toBe(0);
  });

  it("logs one root's unexpected failure and looks at the rest", async () => {
    const folders = await makeFolders("bad", "tv");
    const app = await startServer(folders, ["bad", "tv"], async (rootId) => {
      if (rootId === "bad") throw new Error("disk I/O error");
    });

    await app.look(FIRST_LOOK);

    expect(app.log.lines).toContainEqual({
      level: "error",
      fields: { err: new Error("disk I/O error"), rootId: "bad" },
      message: "Quick look at a media root failed",
    });
    await expect(app.newFiles("tv")).resolves.toMatchObject({ newCount: 0 });
    expect(app.timers.delays).toEqual([DAY]);
  });
});

describe("scans and the look", () => {
  it.each(["scan", "new_files"])(
    "clears a root's result when a %s completes, and only that root's",
    async (kind) => {
      const folders = await makeFolders("movies", "tv");
      await folders.addFile("tv", "Added.mkv");
      const app = await startServer(folders, ["movies", "tv"]);
      await app.look(FIRST_LOOK);

      await send(app.server, "POST", "/media-roots/tv/scan", { kind });
      await app.prober.waitForStarted(1);
      await expect(app.newFiles("tv")).resolves.toMatchObject({ newCount: 1 });
      app.prober.resolveAll(PROBE_RESULT);

      await expect(waitForScan(app.server, "tv")).resolves.toMatchObject({
        phase: "completed",
      });
      await expect(app.newFiles("tv")).resolves.toMatchObject({
        newCount: 0,
        changedCount: 0,
      });
      await expect(app.newFiles("movies")).resolves.not.toBeNull();
    },
  );

  it("never shows a completed scan beside the files it cleared when it ends while the roots are read", async () => {
    const folders = await makeFolders("tv");
    await folders.addFile("tv", "Added.mkv");
    // The look's own connection, so holding its read never holds the scan.
    const own = countQueries(
      (await openTestDatabase(folders.dataDirectory)).db,
    );
    const app = await startServer(folders, ["tv"], undefined, { db: own.db });
    await app.look(FIRST_LOOK);
    await send(app.server, "POST", "/media-roots/tv/scan");
    await app.prober.waitForStarted(1);

    const connection = createBarrier();
    const held = own.db.connection().execute(() => connection.wait());
    try {
      await connection.reached;
      const before = own.count();
      const roots = send(app.server, "GET", "/media-roots");
      await vi.waitFor(() => expect(own.count()).toBe(before + 1));
      app.prober.resolveAll(PROBE_RESULT);
      await expect(waitForScan(app.server, "tv")).resolves.toMatchObject({
        phase: "completed",
      });
      connection.release();

      // Still running, so the web app asks again.
      await expect(roots).resolves.toMatchObject({
        body: [{ scan: { phase: "probing" }, newFiles: { newCount: 0 } }],
      });
    } finally {
      connection.release();
      await held;
    }
  });

  it.each(["scan", "new_files"])(
    "keeps a root's result when a %s fails or is cancelled",
    async (kind) => {
      const folders = await makeFolders("tv");
      await folders.addFile("tv", "Added.mkv");
      const app = await startServer(folders, ["tv"]);
      await app.look(FIRST_LOOK);
      const last = await app.newFiles("tv");

      await send(app.server, "POST", "/media-roots/tv/scan", { kind });
      await app.prober.waitForStarted(1);
      await send(app.server, "DELETE", "/media-roots/tv/scan");
      app.prober.rejectCancelled(join(folders.folder("tv"), "Added.mkv"));
      await expect(waitForScan(app.server, "tv")).resolves.toMatchObject({
        phase: "cancelled",
      });
      await expect(app.newFiles("tv")).resolves.toEqual(last);

      await rm(folders.folder("tv"), { recursive: true });
      await send(app.server, "POST", "/media-roots/tv/scan", { kind });
      await expect(waitForScan(app.server, "tv")).resolves.toMatchObject({
        phase: "failed",
      });
      await expect(app.newFiles("tv")).resolves.toEqual(last);
    },
  );

  it.each([
    { name: "still runs", finishFirst: false },
    { name: "has already completed", finishFirst: true },
  ])(
    "stores nothing for a root whose scan began during its look and $name",
    async ({ finishFirst }) => {
      const folders = await makeFolders("tv");
      await folders.addFile("tv", "Added.mkv");
      const listing = createBarrier();
      const app = await startServer(folders, ["tv"], () => listing.wait());
      app.timers.fire(FIRST_LOOK);
      await listing.reached;

      await send(app.server, "POST", "/media-roots/tv/scan");
      await app.prober.waitForStarted(1);
      const finish = () => {
        app.prober.resolveAll(PROBE_RESULT);
        return waitForScan(app.server, "tv");
      };
      if (finishFirst) await finish();
      listing.release();
      await app.passEnds();
      if (!finishFirst) await finish();

      await expect(app.newFiles("tv")).resolves.toMatchObject({
        newCount: 0,
        changedCount: 0,
      });
      expect(app.skips()).toEqual([
        { rootId: "tv", reason: "scanned during the look" },
      ]);
    },
  );
});

describe("turning the look off and on", () => {
  it("is on until turned off, which forgets every result and lasts through a restart", async () => {
    const folders = await makeFolders("tv");
    await folders.addFile("tv", "Added.mkv");
    const first = await startServer(folders, ["tv"]);
    await expect(send(first.server, "GET", URL)).resolves.toEqual({
      status: 200,
      body: { enabled: true, looking: false },
    });
    await first.look(FIRST_LOOK);

    await expect(
      send(first.server, "PUT", URL, { enabled: false }),
    ).resolves.toEqual({
      status: 200,
      body: { enabled: false, looking: false },
    });
    expect(first.timers.delays).toEqual([]);
    await expect(first.newFiles("tv")).resolves.toBeNull();
    await first.server.close();

    const second = await startServer(folders, []);
    expect(second.timers.delays).toEqual([]);
    await expect(second.newFiles("tv")).resolves.toBeNull();
    await expect(send(second.server, "GET", URL)).resolves.toMatchObject({
      body: { enabled: false },
    });

    // Scan new files needs no look.
    await send(second.server, "POST", "/media-roots/tv/scan", {
      kind: "new_files",
    });
    await second.prober.waitForStarted(1);
    second.prober.resolveAll(PROBE_RESULT);
    await expect(waitForScan(second.server, "tv")).resolves.toMatchObject({
      phase: "completed",
      discoveredCount: 1,
    });
  });

  it("looks at once when turned on, and says so until the pass ends", async () => {
    const folders = await makeFolders("tv");
    await folders.addFile("tv", "Added.mkv");
    const listing = createBarrier();
    const app = await startServer(folders, ["tv"], () => listing.wait());
    await send(app.server, "PUT", URL, { enabled: false });

    await expect(
      send(app.server, "PUT", URL, { enabled: true }),
    ).resolves.toEqual({ status: 200, body: { enabled: true, looking: true } });
    await listing.reached;
    await expect(send(app.server, "GET", URL)).resolves.toMatchObject({
      body: { looking: true },
    });

    // A second click shares the running pass.
    await send(app.server, "PUT", URL, { enabled: true });
    listing.release();
    await app.passEnds();
    expect(app.looked).toEqual(["tv"]);
    await expect(app.newFiles("tv")).resolves.toMatchObject({ newCount: 1 });
    expect(app.timers.delays).toEqual([DAY]);
  });

  it("says nothing waits after a scan while off, and nothing at all for a root not scanned since", async () => {
    const folders = await makeFolders("movies", "tv");
    await folders.addFile("tv", "Added.mkv");
    const app = await startServer(folders, ["movies", "tv"]);
    await app.look(FIRST_LOOK);
    await send(app.server, "PUT", URL, { enabled: false });

    await send(app.server, "POST", "/media-roots/tv/scan");
    await app.prober.waitForStarted(1);
    app.prober.resolveAll(PROBE_RESULT);
    await waitForScan(app.server, "tv");

    await expect(app.newFiles("tv")).resolves.toMatchObject({
      newCount: 0,
      changedCount: 0,
    });
    await expect(app.newFiles("movies")).resolves.toBeNull();
  });

  it("waits for a slow drive when turned off and on, instead of skipping it for a day", async () => {
    const folders = await makeFolders("tv");
    await folders.addFile("tv", "Added.mkv");
    const waking = createBarrier();
    const app = await startServer(folders, ["tv"], () => waking.wait());
    app.timers.fire(FIRST_LOOK);
    await waking.reached;

    await send(app.server, "PUT", URL, { enabled: false });
    await send(app.server, "PUT", URL, { enabled: true });
    waking.release();
    await app.passEnds();

    expect(app.skips()).toEqual([]);
    await expect(app.newFiles("tv")).resolves.toMatchObject({ newCount: 1 });
  });

  it("stores nothing from a pass that was running when it was turned off", async () => {
    const folders = await makeFolders("tv", "zz");
    await folders.addFile("tv", "Added.mkv");
    const listing = createBarrier();
    const app = await startServer(folders, ["tv", "zz"], () => listing.wait());
    app.timers.fire(FIRST_LOOK);
    await listing.reached;

    await expect(
      send(app.server, "PUT", URL, { enabled: false }),
    ).resolves.toMatchObject({ body: { enabled: false, looking: false } });
    listing.release();
    await app.server.close();

    expect(app.looked).toEqual(["tv"]);
    expect(app.timers.delays).toEqual([]);
    expect(app.log.lines).toEqual([]);
  });

  it.each([
    {},
    { enabled: "yes" },
    { enabled: true, hour: 3 },
    { enabled: null },
  ])("refuses the body %j", async (body) => {
    const app = await startServer(await makeFolders(), []);

    await expect(send(app.server, "PUT", URL, body)).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request" } },
    });
    await expect(send(app.server, "GET", URL)).resolves.toMatchObject({
      body: { enabled: true, looking: false },
    });
  });
});

describe("shutdown", () => {
  it.each([
    { name: "a pass", restarted: false },
    { name: "a restarted pass", restarted: true },
  ])(
    "ends $name held by a drive that never answers, then closes cleanly",
    async ({ restarted }) => {
      const folders = await makeFolders("tv");
      const app = await startServer(folders, ["tv"], () => NEVER);
      app.timers.fire(FIRST_LOOK);
      await vi.waitFor(() => expect(app.looked).toEqual(["tv"]));

      // Off and on first, so the pass being closed is waiting for the earlier look.
      if (restarted) {
        await send(app.server, "PUT", URL, { enabled: false });
        await send(app.server, "PUT", URL, { enabled: true });
      }

      await settleWithin(app.server.close(), 2_000, "Closing the server");

      expect(app.timers.delays).toEqual([]);
      expect(app.log.lines).toEqual([]);
    },
  );

  it("does not wait for a dead drive when closed as a pass starts", async () => {
    const folders = await makeFolders("tv");
    const app = await startServer(folders, ["tv"], () => NEVER);
    app.timers.fire(FIRST_LOOK);
    await app.timeOut();
    await app.passEnds();

    app.timers.fire(DAY);
    // Stopped in the same turn, before the pass has begun its first wait.
    await settleWithin(app.service.shutdown(), 2_000, "Stopping the look");

    expect(app.timers.delays).toEqual([]);
  });
});
