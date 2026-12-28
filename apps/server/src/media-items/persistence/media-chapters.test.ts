import type { ChapterMark } from "@krazitv/media";
import { afterEach, describe, expect, it } from "vitest";

import {
  FIXTURE_TIME,
  rootFixture,
  titledItemFixture,
} from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import {
  CHAPTERS_VERSION,
  findChapters,
  haveChaptersBeenRead,
  saveUnreadChapters,
  toChapterRows,
} from "./media-chapters.js";

afterEach(cleanUpTestEnvironment);

const OLD: ChapterMark[] = [
  { startMs: 1_000, title: null },
  { startMs: 2_000, title: "Old" },
];
const NEW: ChapterMark[] = [{ startMs: 5_000, title: "New" }];

describe("saveUnreadChapters", () => {
  it.each([
    { name: "never read", item: { chapters_version: null }, saved: true },
    { name: "of an older version", item: { chapters_version: 0 }, saved: true },
    {
      name: "a scan has read",
      item: { chapters_version: CHAPTERS_VERSION },
      saved: false,
    },
    {
      name: "of a removed item",
      item: { chapters_version: null, removed_at: FIXTURE_TIME },
      saved: false,
    },
  ])("replaces chapters $name: $saved", async ({ item, saved }) => {
    const { db } = await openTestDatabase();
    await db.insertInto("media_roots").values(rootFixture).execute();
    await db
      .insertInto("media_items")
      .values(titledItemFixture("a", item))
      .execute();
    await db
      .insertInto("media_chapters")
      .values(toChapterRows("a", OLD))
      .execute();

    await saveUnreadChapters(db, "a", NEW);

    await expect(findChapters(db, "a")).resolves.toEqual(saved ? NEW : OLD);
    await expect(haveChaptersBeenRead(db, "a")).resolves.toBe(
      saved || item.chapters_version === CHAPTERS_VERSION,
    );
  });
});
