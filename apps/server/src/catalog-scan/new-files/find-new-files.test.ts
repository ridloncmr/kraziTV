import { rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  MediaDiscoveryError,
  readFileState,
  type FileState,
} from "@krazitv/media";
import { afterEach, describe, expect, it } from "vitest";

import {
  animeRootFixture,
  FIXTURE_TIME,
  rootFixture,
  titledItemFixture,
} from "../../testing/catalog-fixtures.js";
import {
  discoveredFiles,
  PROBE_RESULT,
  type Discover,
} from "../../testing/discovery-fixtures.js";
import { flushMicrotasks } from "../../testing/flush-microtasks.js";
import { manualClock } from "../../testing/manual-clock.js";
import { createBarrier } from "../../testing/test-barrier.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { CatalogScanWriter } from "../writer/catalog-scan-writer.js";
import type { CatalogCandidate } from "../contracts.js";
import { findNewFiles } from "./find-new-files.js";

const ROOT = { id: rootFixture.id, path: rootFixture.path };
const STORED = {
  probed_file_size: 700,
  probed_file_modified_at: FIXTURE_TIME,
};
const NOW = FIXTURE_TIME + 60 * 60_000;
const NOTHING_NEW = {
  kind: "found",
  newFiles: [],
  changedFiles: [],
  seenPathKeys: [],
  recentCount: 0,
};

afterEach(cleanUpTestEnvironment);

/** The state of a file last written at the fixture time. */
function stateOfSize(fileSize: number): FileState {
  return {
    stamp: { fileSize, fileModifiedAt: FIXTURE_TIME },
    changedAt: FIXTURE_TIME,
  };
}

/** Opens a database with two roots and the first root's given items. */
async function setup(items: Parameters<typeof titledItemFixture>[] = []) {
  const { db } = await openTestDatabase();
  await db
    .insertInto("media_roots")
    .values([rootFixture, animeRootFixture])
    .execute();
  if (items.length > 0) {
    await db
      .insertInto("media_items")
      .values(items.map((item) => titledItemFixture(...item)))
      .execute();
  }
  /** Finds new files over a fake listing in which every file is 700 bytes. */
  const find = (
    names: string[],
    options: Partial<Parameters<typeof findNewFiles>[1]> = {},
  ) =>
    findNewFiles(ROOT, {
      db,
      signal: new AbortController().signal,
      now: () => NOW,
      discover: () => Promise.resolve(discoveredFiles(...names)),
      readState: () => Promise.resolve(stateOfSize(700)),
      ...options,
    });
  return { db, find };
}

describe("findNewFiles", () => {
  it("compares a listing with the root's rows and deleted files", async () => {
    const { db, find } = await setup([
      ["same", STORED],
      ["bigger", { ...STORED, probed_file_size: 600 }],
      ["back", { ...STORED, status: "missing" }],
      ["removed", { ...STORED, removed_at: FIXTURE_TIME }],
    ]);
    const [same, bigger, back, removed, purged, fresh] = discoveredFiles(
      "same",
      "bigger",
      "back",
      "removed",
      "purged",
      "fresh",
    );
    await db
      .insertInto("deleted_media_files")
      .values([
        { media_root_id: ROOT.id, path_key: purged.pathKey },
        // Another root's deletion says nothing about this one.
        { media_root_id: animeRootFixture.id, path_key: fresh.pathKey },
      ])
      .execute();

    await expect(
      find(["same", "bigger", "back", "removed", "purged", "fresh"]),
    ).resolves.toEqual({
      kind: "found",
      newFiles: [back, fresh],
      changedFiles: [bigger],
      seenPathKeys: [same.pathKey, removed.pathKey, purged.pathKey],
      recentCount: 0,
    });
  });

  it("never reports a file whose probe failed, and writes nothing", async () => {
    const { db, find } = await setup([
      ["broken", { status: "probe_failed", probe_error: "unreadable" }],
    ]);
    await db
      .insertInto("deleted_media_files")
      .values({ media_root_id: ROOT.id, path_key: "gone" })
      .execute();
    const readTables = () =>
      Promise.all([
        db.selectFrom("media_roots").selectAll().execute(),
        db.selectFrom("media_items").selectAll().execute(),
        db.selectFrom("deleted_media_files").selectAll().execute(),
        db.selectFrom("saved_probes").selectAll().execute(),
      ]);
    const before = await readTables();

    const seen = {
      ...NOTHING_NEW,
      seenPathKeys: [discoveredFiles("broken")[0].pathKey],
    };
    await expect(find(["broken"])).resolves.toEqual(seen);
    await expect(find(["broken"])).resolves.toEqual(seen);
    await expect(readTables()).resolves.toEqual(before);
  });

  it("never reports a file whose replacement failed its probe", async () => {
    const { db, find } = await setup();
    const writer = new CatalogScanWriter(db);
    const [file] = discoveredFiles("replaced");
    const scanned = { ...file, title: "replaced", probedAt: FIXTURE_TIME };
    const commit = (candidate: CatalogCandidate) =>
      writer.commit({
        rootId: ROOT.id,
        scannedAt: FIXTURE_TIME,
        candidates: [candidate],
      });
    await commit({
      ...scanned,
      ...PROBE_RESULT,
      status: "available",
      fileSize: 600,
      fileModifiedAt: FIXTURE_TIME,
    });
    await expect(find(["replaced"])).resolves.toMatchObject({
      changedFiles: [file],
    });

    await commit({
      ...scanned,
      status: "probe_failed",
      probeError: "unreadable",
    });

    // The writer keeps the last good probe's size, which still differs.
    await expect(
      db
        .selectFrom("media_items")
        .select(["status", "probed_file_size"])
        .execute(),
    ).resolves.toEqual([{ status: "probe_failed", probed_file_size: 600 }]);
    await expect(find(["replaced"])).resolves.toEqual({
      ...NOTHING_NEW,
      seenPathKeys: [file.pathKey],
    });
  });

  it("reports a root it cannot list as unavailable", async () => {
    const { find } = await setup();
    const discover: Discover = () =>
      Promise.reject(
        new MediaDiscoveryError("root_not_found", "It is gone", ROOT.path),
      );

    await expect(find([], { discover })).resolves.toEqual({
      kind: "unavailable",
      message: "It is gone",
    });
  });

  it("rethrows an unexpected listing error", async () => {
    const { find } = await setup();
    const error = new Error("bug");

    await expect(
      find([], { discover: () => Promise.reject(error) }),
    ).rejects.toBe(error);
  });

  it("reports an empty listing over a cataloged root as unavailable", async () => {
    const { find } = await setup([["same", STORED]]);

    await expect(find([])).resolves.toMatchObject({ kind: "unavailable" });
  });

  it.each([
    ["nothing", []],
    ["only removed items", [["old", { removed_at: FIXTURE_TIME }]]],
  ] satisfies [string, Parameters<typeof titledItemFixture>[]][])(
    "finds nothing new in an empty listing when the catalog has %s",
    async (_name, items) => {
      const { find } = await setup(items);

      await expect(find([])).resolves.toEqual(NOTHING_NEW);
    },
  );

  it("judges age by when the reads began, not when they ended", async () => {
    const { find } = await setup();
    const clock = manualClock(FIXTURE_TIME + 60_000);

    await expect(
      find(["copying"], {
        now: clock.now,
        readState: () => {
          clock.advance(60 * 60_000);
          return Promise.resolve(stateOfSize(700));
        },
      }),
    ).resolves.toMatchObject({ newFiles: [], recentCount: 1 });
  });

  it("holds back a file written while slow reads were running", async () => {
    const { find } = await setup();
    const clock = manualClock(NOW);

    await expect(
      find(["old", "copying"], {
        now: clock.now,
        readState: (path) => {
          if (path.endsWith("old.mkv")) {
            clock.advance(16 * 60_000);
            return Promise.resolve(stateOfSize(700));
          }
          return Promise.resolve({
            stamp: { fileSize: 700, fileModifiedAt: clock.now() },
            changedAt: clock.now(),
          });
        },
      }),
    ).resolves.toMatchObject({
      newFiles: discoveredFiles("old"),
      recentCount: 1,
    });
  });

  it("holds back a file written while its own read hung", async () => {
    const { find } = await setup();
    const clock = manualClock(NOW);

    await expect(
      find(["copying"], {
        now: clock.now,
        readState: () => {
          clock.advance(16 * 60_000);
          return Promise.resolve({
            stamp: { fileSize: 700, fileModifiedAt: clock.now() },
            changedAt: clock.now(),
          });
        },
      }),
    ).resolves.toMatchObject({ newFiles: [], recentCount: 1 });
  });

  it("reads a few files at a time and keeps the listing's order", async () => {
    const { find } = await setup();
    const names = Array.from({ length: 20 }, (_, index) => `file-${index}`);
    let active = 0;
    let maxActive = 0;

    const result = await find(names, {
      readState: async (path) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        // Earlier files take longer, so they settle out of order.
        const turns =
          20 - names.findIndex((name) => path.endsWith(`${name}.mkv`));
        for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
        active -= 1;
        return stateOfSize(700);
      },
    });

    expect(maxActive).toBe(3);
    expect(result).toMatchObject({ newFiles: discoveredFiles(...names) });
  });

  it("rejects when stopped while listing", async () => {
    const { find } = await setup();
    const controller = new AbortController();

    await expect(
      find([], {
        signal: controller.signal,
        discover: (path) => {
          controller.abort();
          return Promise.reject(
            new MediaDiscoveryError("cancelled", "Stopped", path),
          );
        },
      }),
    ).rejects.toMatchObject({ code: "cancelled" });
  });

  it("rejects when stopped while reading, and starts no more reads", async () => {
    const { find } = await setup();
    const controller = new AbortController();
    const barrier = createBarrier();
    let reads = 0;
    const result = find(["a", "b", "c", "d", "e"], {
      signal: controller.signal,
      readState: async () => {
        reads += 1;
        await barrier.wait();
        return stateOfSize(700);
      },
    });
    const rejection = expect(result).rejects.toThrow();
    await barrier.reached;
    controller.abort();
    barrier.release();

    await rejection;
    expect(reads).toBe(3);
  });

  it("reads one file at a time when asked, and settles only once a stopped read has", async () => {
    const { find } = await setup();
    const controller = new AbortController();
    const barrier = createBarrier();
    let reads = 0;
    let settled = false;
    const result = find(["a", "b", "c"], {
      signal: controller.signal,
      oneCallAtATime: true,
      readState: (path, options) =>
        readFileState(path, {
          ...options,
          stat: async () => {
            reads += 1;
            await barrier.wait();
            return { size: 700, mtimeMs: FIXTURE_TIME };
          },
        }),
    }).finally(() => (settled = true));
    const rejection = expect(result).rejects.toThrow();
    await barrier.reached;
    controller.abort();
    await flushMicrotasks(20);
    expect(settled).toBe(false);

    barrier.release();
    await rejection;
    expect(reads).toBe(1);
  });

  it.each([true, false])(
    "lists the root with one call at a time only when asked (%s)",
    async (oneCallAtATime) => {
      const { find } = await setup();
      let asked: boolean | undefined;

      await find([], {
        oneCallAtATime,
        discover: (_path, options) => {
          asked = options.oneCallAtATime;
          return Promise.resolve([]);
        },
      });

      expect(asked).toBe(oneCallAtATime);
    },
  );

  it("counts a file deleted before its read as still copying, not the drive as gone", async () => {
    const { db } = await setup();
    const folder = await createTemporaryDirectory();
    for (const name of ["Deleted.mkv", "Kept.mkv"]) {
      await writeFile(join(folder, name), "media");
    }

    await expect(
      findNewFiles(
        { id: ROOT.id, path: folder },
        {
          db,
          signal: new AbortController().signal,
          now: () => Date.now() + 16 * 60_000,
          readState: async (path, options) => {
            if (path.endsWith("Deleted.mkv")) await rm(path);
            return readFileState(path, options);
          },
        },
      ),
    ).resolves.toMatchObject({
      newFiles: [{ path: join(folder, "Kept.mkv") }],
      recentCount: 1,
    });
  });

  it("finds a real file once it has sat for fifteen minutes", async () => {
    const { db } = await setup();
    const folder = await createTemporaryDirectory();
    const path = join(folder, "Episode.mkv");
    await writeFile(path, "media");
    // As a copy that keeps the original's modified time does.
    await utimes(path, new Date(FIXTURE_TIME), new Date(FIXTURE_TIME));
    const findAt = (time: number) =>
      findNewFiles(
        { id: ROOT.id, path: folder },
        { db, signal: new AbortController().signal, now: () => time },
      );

    await expect(findAt(Date.now())).resolves.toMatchObject({
      newFiles: [],
      recentCount: 1,
    });
    await expect(findAt(Date.now() + 16 * 60_000)).resolves.toMatchObject({
      newFiles: [{ path }],
      recentCount: 0,
    });
  });
});
