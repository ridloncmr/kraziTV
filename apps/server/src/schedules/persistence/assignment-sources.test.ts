import { afterEach, expect, it } from "vitest";

import { insertMembers } from "../../media-collections/persistence/collection-rows.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { loadCollectionMembers } from "./assignment-sources.js";

afterEach(cleanUpTestEnvironment);

it("loads every member of a large collection in saved order, and lets the server work meanwhile", async () => {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_collections").values(collectionFixture).execute();
  const ids = Array.from({ length: 4_100 }, (_, index) => `item-${index}`);
  await insertTitledItems(db, ids);
  // Saved last first, so neither ID nor insertion order passes for it.
  const saved = ids.toReversed();
  await insertMembers(db, collectionFixture.id, saved, FIXTURE_TIME);
  let eventLoopRan = false;
  setImmediate(() => {
    eventLoopRan = true;
  });

  const members = await loadCollectionMembers(db, collectionFixture.id);

  expect(eventLoopRan).toBe(true);
  expect(members.map(({ id }) => id)).toEqual(saved);
});
