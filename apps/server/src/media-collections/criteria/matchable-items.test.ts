import { afterEach, expect, it } from "vitest";

import {
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
  titledItemFixture,
} from "../../testing/catalog-fixtures.js";
import { episodeFacts } from "../../testing/collection-fixtures.js";
import { correctionRow } from "../../testing/metadata-match-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { readMatchableItems } from "./matchable-items.js";

afterEach(cleanUpTestEnvironment);

it("reads cataloged items' effective facts, skipping removed items and unmatching a series corrected to another name", async () => {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db
    .insertInto("media_items")
    .values([
      titledItemFixture("pilot"),
      titledItemFixture("missing", { status: "missing" }),
      titledItemFixture("removed", { removed_at: FIXTURE_TIME }),
      titledItemFixture("corrected"),
      titledItemFixture("mapped"),
      titledItemFixture("mapped-expired"),
    ])
    .execute();
  await db
    .insertInto("content_facts")
    .values([
      episodeFacts("pilot", 2316, 1, 1),
      episodeFacts("missing", 2316, 1, 2),
      episodeFacts("removed", 2316, 1, 3),
      episodeFacts("corrected", 2316, 1, 4),
      episodeFacts("mapped", 2316, 1, 6),
      // Expiry drops the series name but keeps its TMDB ID.
      { ...episodeFacts("mapped-expired", 2316, 1, 7), series_name: null },
    ])
    .execute();
  await db
    .insertInto("metadata_corrections")
    .values([
      correctionRow("pilot", { season_number: 3 }),
      correctionRow("corrected", { series_name: "Parks and Recreation" }),
      // Track mapping stores the chosen series' own name as a correction.
      correctionRow("mapped", { series_name: "The Office" }),
      correctionRow("mapped-expired", { series_name: "The Office" }),
    ])
    .execute();

  const items = await readMatchableItems(db);

  expect(
    items
      .map((item) => ({
        id: item.id,
        status: item.status,
        season: item.metadata.seasonNumber,
        series: item.identity.seriesTmdbId,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  ).toEqual([
    { id: "corrected", status: "available", season: 1, series: null },
    { id: "mapped", status: "available", season: 1, series: 2316 },
    { id: "mapped-expired", status: "available", season: 1, series: 2316 },
    { id: "missing", status: "missing", season: 1, series: 2316 },
    { id: "pilot", status: "available", season: 3, series: 2316 },
  ]);
});

it("reads a library larger than one read whole and in stored order, letting the server work in between", async () => {
  const { db } = await openTestDatabase();
  // Names that sort against the order they are stored in.
  const ids = Array.from(
    { length: 4_100 },
    (_, index) => `item-${String(9_999 - index)}`,
  );
  await db.insertInto("media_roots").values(rootFixture).execute();
  await insertTitledItems(db, ids);
  // Around where the first read ends.
  const removed = [ids[3_999], ids[4_000]];
  await db
    .updateTable("media_items")
    .set({ removed_at: FIXTURE_TIME })
    .where("id", "in", removed)
    .execute();
  let queries = 0;
  let queriesWhenEventLoopRan: number | undefined;
  const counter = countQueries(db, () => {
    queries += 1;
    if (queries === 1) {
      setImmediate(() => {
        queriesWhenEventLoopRan = queries;
      });
    }
  });

  const items = await readMatchableItems(counter.db);

  expect(items.map(({ id }) => id)).toEqual(
    ids.filter((id) => !removed.includes(id)),
  );
  expect(queriesWhenEventLoopRan).toBeLessThan(queries);
});
