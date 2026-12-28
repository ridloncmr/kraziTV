import type { ChapterMark } from "@krazitv/media";
import { afterEach, describe, expect, it } from "vitest";

import {
  findChapters,
  findItemsWithUnreadChapters,
} from "../../media-items/persistence/media-chapters.js";
import {
  FIXTURE_TIME,
  itemFixture,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { PROBE_RESULT } from "../../testing/discovery-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { sequentialIds } from "../../testing/record-sources.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import type { CatalogCandidate } from "../contracts.js";
import { CatalogScanWriter } from "./catalog-scan-writer.js";

const TWO_AT_ONCE: ChapterMark[] = [
  { startMs: 0, title: "Opening" },
  { startMs: 600_000, title: null },
  { startMs: 600_000, title: "Act 2" },
];

afterEach(cleanUpTestEnvironment);

// Opens a migrated database holding the fixture root and its one item, whose
// chapters no scan has read. `commit` stages the given outcome for each path.
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_items").values(itemFixture).execute();
  const counter = countQueries(db);
  const writer = new CatalogScanWriter(counter.db, {
    createId: sequentialIds("item"),
  });
  const commit = (
    chapters: ChapterMark[] | null | "failed",
    pathKeys: readonly string[] = [itemFixture.path_key],
  ) =>
    writer.commit({
      rootId: rootFixture.id,
      scannedAt: FIXTURE_TIME,
      candidates: pathKeys.map((path): CatalogCandidate => {
        const file = {
          path,
          pathKey: path,
          title: "Example",
          probedAt: FIXTURE_TIME,
        };
        return chapters === "failed"
          ? { ...file, status: "probe_failed", probeError: "ffprobe failed" }
          : { ...file, ...PROBE_RESULT, status: "available", chapters };
      }),
    });
  return { db, commit, count: counter.count };
}

describe("writeChapters", () => {
  it("stores an item's chapters in file order and replaces them on the next scan", async () => {
    const { db, commit } = await setup();

    await commit(TWO_AT_ONCE);
    await expect(findChapters(db, itemFixture.id)).resolves.toEqual(
      TWO_AT_ONCE,
    );

    await commit([{ startMs: 5_000, title: "New cut" }]);
    await expect(findChapters(db, itemFixture.id)).resolves.toEqual([
      { startMs: 5_000, title: "New cut" },
    ]);

    await commit([]);
    await expect(findChapters(db, itemFixture.id)).resolves.toEqual([]);
    await expect(findItemsWithUnreadChapters(db)).resolves.toEqual([]);
  });

  it("keeps the stored chapters, and that they were read, when a probe fails", async () => {
    const { db, commit } = await setup();
    await commit(TWO_AT_ONCE);

    await commit("failed");

    await expect(findChapters(db, itemFixture.id)).resolves.toEqual(
      TWO_AT_ONCE,
    );
    await expect(
      db.selectFrom("media_items").select("chapters_version").execute(),
    ).resolves.toEqual([{ chapters_version: 1 }]);
  });

  it("marks an item not read yet, with no chapters, when its result has none to give", async () => {
    const { db, commit } = await setup();
    await commit(TWO_AT_ONCE);

    await commit(null);

    await expect(findChapters(db, itemFixture.id)).resolves.toEqual([]);
    await expect(findItemsWithUnreadChapters(db)).resolves.toEqual([
      itemFixture.id,
    ]);
  });

  it("writes many files' chapters in statements bounded by chunks", async () => {
    const { db, commit, count } = await setup();
    const pathKeys = Array.from({ length: 501 }, (_, i) => `/bulk/${i}.mkv`);
    await commit([], pathKeys);
    const withoutChapters = count();

    await commit(TWO_AT_ONCE, pathKeys);

    // The first commit also marked the fixture item missing. 1,503 chapters
    // fill four chunks.
    expect(count() - withoutChapters).toBe(withoutChapters - 1 + 4);
    const { stored } = await db
      .selectFrom("media_chapters")
      .select((eb) => eb.fn.countAll<number>().as("stored"))
      .executeTakeFirstOrThrow();
    expect(stored).toBe(1_503);
  });
});
