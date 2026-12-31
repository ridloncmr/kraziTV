import { BreakDetectionError, type BreakCandidate } from "@krazitv/media";
import { afterEach, describe, expect, it } from "vitest";

import type {
  BreaksFilter,
  CatalogFilter,
} from "../../media-items/contracts.js";
import { MediaItemRepository } from "../../media-items/persistence/media-item-repository.js";
import {
  FADE,
  FOUND,
  MARK,
  MINUTE,
  setUpBreakScans,
} from "../../testing/break-scan-setup.js";
import {
  insertTitledItems,
  itemFixtureAt,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { cleanUpTestEnvironment } from "../../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const TWO_MARKS = [MARK, { startMs: 70 * MINUTE, title: null }];
const EVERY_VALUE: BreaksFilter[] = [
  "has_breaks",
  "none_found",
  "uses_chapter_marks",
  "not_checked",
];

/** Starts a break scan service with short calls to check a file and to list by breaks. */
async function setup() {
  const context = await setUpBreakScans();
  const { db, service, detector } = context;
  /** Checks one file, finding these candidates or failing. */
  const check = async (id: string, found: BreakCandidate[] | "fails") => {
    const count = detector.started.length + 1;
    await service.request(id);
    const run = await context.started(count);
    if (found === "fails") run.reject(new BreakDetectionError("FFmpeg failed"));
    else run.resolve({ ...FOUND, candidates: found });
    await context.settled(id);
  };
  const mediaItems = new MediaItemRepository(db);
  const list = async (
    breaks: BreaksFilter[],
    { search = "", limit = 50, offset = 0 } = {},
  ) => {
    const page = await mediaItems.list({
      search,
      limit,
      offset,
      filter: { breaks },
    });
    return { ids: page.items.map(({ id }) => id), total: page.total };
  };
  /** The values one file is listed under. */
  const valuesOf = async (id: string) => {
    const values: BreaksFilter[] = [];
    for (const value of EVERY_VALUE) {
      if ((await list([value])).ids.includes(id)) values.push(value);
    }
    return values;
  };
  return { ...context, check, list, valuesOf };
}

describe("the breaks filter", () => {
  it("lists a file never checked as not checked", async () => {
    const { valuesOf } = await setup();

    await expect(valuesOf("a")).resolves.toEqual(["not_checked"]);
  });

  it("tells a checked file with a trusted break from one with none", async () => {
    const { check, valuesOf } = await setup();

    await check("a", [FADE]);
    // Black alone is only a possible break.
    await check("b", [{ ...FADE, silenceMs: null }]);

    await expect(valuesOf("a")).resolves.toEqual(["has_breaks"]);
    await expect(valuesOf("b")).resolves.toEqual(["none_found"]);
  });

  it("lists a file on no channel by its chapter marks, which are breaks", async () => {
    const { readChapters, valuesOf } = await setup();

    await readChapters("a", TWO_MARKS);

    await expect(valuesOf("a")).resolves.toEqual([
      "has_breaks",
      "uses_chapter_marks",
    ]);
  });

  it("follows the owner's edits rather than what was found", async () => {
    const { check, service, valuesOf } = await setup();
    await check("a", [FADE]);

    await service.edit("a", { kind: "remove", instantMs: FADE.instantMs });
    await service.edit("b", { kind: "add", instantMs: FADE.instantMs });

    await expect(valuesOf("a")).resolves.toEqual(["none_found"]);
    await expect(valuesOf("b")).resolves.toEqual(["has_breaks", "not_checked"]);
  });

  it("lists a file as not checked until a check of it as it is now succeeds", async () => {
    const { check, catalogNewVersion, detector, valuesOf } = await setup();
    await check("b", "fails");
    await expect(valuesOf("b")).resolves.toEqual(["not_checked"]);
    await check("a", []);
    await check("a", "fails");
    await expect(valuesOf("a")).resolves.toEqual(["none_found"]);

    await catalogNewVersion();
    await expect(valuesOf("a")).resolves.toEqual(["not_checked"]);

    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await check("a", []);
    await expect(valuesOf("a")).resolves.toEqual(["none_found"]);
  });

  it.each(["commercial", "infomercial"] as const)(
    "lists a %s under no value, whatever was found while it was a show",
    async (clipType) => {
      const { check, db, list } = await setup();
      await insertTitledItems(db, ["c", "d"]);
      await check("a", [FADE]);
      await check("b", []);
      await db
        .updateTable("media_items")
        .set({ effective_clip_type: clipType })
        .where("id", "in", ["a", "b", "c"])
        .execute();

      await expect(list(EVERY_VALUE)).resolves.toEqual({
        ids: ["d"],
        total: 1,
      });
    },
  );

  it("matches any ticked value, together with the search", async () => {
    const { check, db, list } = await setup();
    await insertTitledItems(db, ["c"]);
    await check("a", [FADE]);
    await check("b", []);

    await expect(list(["has_breaks", "none_found"])).resolves.toEqual({
      ids: ["a", "b"],
      total: 2,
    });
    await expect(
      list(["none_found", "not_checked"], { search: "c.mkv" }),
    ).resolves.toEqual({ ids: ["c"], total: 1 });
  });

  it.each<[string, Omit<CatalogFilter, "breaks">]>([
    ["another filter field", { statuses: ["missing"] }],
    [
      "a folder",
      {
        folder: { mediaRootId: rootFixture.id, path: `${rootFixture.path}/tv` },
      },
    ],
  ])("keeps only files that also match %s", async (_, other) => {
    const { check, db } = await setup();
    // Both checked files have a break, but only "gone" matches the rest.
    await db
      .insertInto("media_items")
      .values(itemFixtureAt("gone", `${rootFixture.path}/tv/gone.mkv`))
      .execute();
    await check("a", [FADE]);
    await check("gone", [FADE]);
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "=", "gone")
      .execute();

    const page = await new MediaItemRepository(db).list({
      search: "",
      limit: 50,
      offset: 0,
      filter: { ...other, breaks: ["has_breaks"] },
    });

    expect(page.items.map(({ id }) => id)).toEqual(["gone"]);
    expect(page.total).toBe(1);
  });

  it("pages through only the files it keeps, letting the server work in between", async () => {
    const { db, check, list } = await setup();
    const ids = Array.from(
      { length: 1_200 },
      (_, index) => `item-${String(index).padStart(4, "0")}`,
    );
    await insertTitledItems(db, ids);
    await check("a", [FADE]);
    await check("item-0001", [FADE]);
    const unchecked = ["b", ...ids.filter((id) => id !== "item-0001")];
    let isDone = false;
    let turns = 0;
    const count = () => {
      turns += 1;
      if (!isDone) setImmediate(count);
    };
    setImmediate(count);

    const last = await list(["not_checked"], { limit: 10, offset: 1_195 });
    isDone = true;

    expect(last).toEqual({ ids: unchecked.slice(1_195), total: 1_200 });
    // One before each of three chunks of files.
    expect(turns).toBeGreaterThanOrEqual(3);
    await expect(
      list(["not_checked"], { limit: 3, offset: 0 }),
    ).resolves.toEqual({ ids: unchecked.slice(0, 3), total: 1_200 });
    await expect(
      list(["has_breaks"], { limit: 1, offset: 1 }),
    ).resolves.toEqual({ ids: ["item-0001"], total: 2 });
  });

  it("works out breaks only for what the other filters keep", async () => {
    const { db } = await setup();
    await insertTitledItems(
      db,
      Array.from({ length: 1_000 }, (_, index) => `item-${index}`),
    );
    const counter = countQueries(db);

    const page = await new MediaItemRepository(counter.db).list({
      search: "b.mkv",
      limit: 50,
      offset: 0,
      filter: { breaks: ["not_checked"] },
    });

    expect(page.total).toBe(1);
    expect(counter.rows()).toBeLessThan(10);
  });
});
