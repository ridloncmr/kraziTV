import { sql, type Kysely } from "kysely";
import { afterEach, expect, it } from "vitest";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";

import { insertMembers } from "../../media-collections/persistence/collection-rows.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  assignmentFixture,
  channelFixture,
} from "../../testing/channel-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { writeMembers } from "../../programming-assignments/persistence/assignment-members.js";
import type { MemberSource } from "../../programming-assignments/contracts.js";
import {
  loadCollectionMembers,
  loadProgrammingAssignments,
} from "./assignment-sources.js";

afterEach(cleanUpTestEnvironment);

const COLLECTION: MemberSource = {
  kind: "collection",
  mediaCollectionId: collectionFixture.id,
};

function file(mediaItemId: string): MemberSource {
  return { kind: "media_item", mediaItemId };
}

// A channel with one show per member list, in order, over the named files and
// a collection of the files whose IDs start with "episode".
async function seedShows(
  itemIds: readonly string[],
  shows: readonly (readonly MemberSource[])[],
): Promise<Kysely<DatabaseSchema>> {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_collections").values(collectionFixture).execute();
  await insertTitledItems(db, itemIds);
  await insertMembers(
    db,
    collectionFixture.id,
    itemIds.filter((id) => id.startsWith("episode")),
    FIXTURE_TIME,
  );
  for (const [order, members] of shows.entries()) {
    const show = {
      ...assignmentFixture,
      id: `show-${order}`,
      assignment_order: order,
    };
    await db
      .insertInto("programming_source_assignments")
      .values(show)
      .execute();
    await writeMembers(db, show, members, FIXTURE_TIME);
  }
  return db;
}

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

it("loads each show's files and collections in saved member order, files missing or removed included", async () => {
  const db = await seedShows(
    ["a", "b", "c", "d", "episode-1", "episode-2"],
    [
      [file("d"), COLLECTION, file("a")],
      [file("c"), file("b")],
    ],
  );
  await db
    .updateTable("media_items")
    .set({ status: "missing" })
    .where("id", "=", "a")
    .execute();
  await db
    .updateTable("media_items")
    .set({ removed_at: FIXTURE_TIME })
    .where("id", "=", "c")
    .execute();

  const shows = await loadProgrammingAssignments(db, channelFixture.id);

  expect(shows).toMatchObject([
    {
      id: "show-0",
      members: [
        { kind: "media_item", media: { id: "d", status: "available" } },
        {
          kind: "collection",
          mediaCollectionId: collectionFixture.id,
          members: [{ id: "episode-1" }, { id: "episode-2" }],
        },
        { kind: "media_item", media: { id: "a", status: "missing" } },
      ],
    },
    {
      id: "show-1",
      members: [
        { kind: "media_item", media: { id: "c" } },
        { kind: "media_item", media: { id: "b" } },
      ],
    },
  ]);
});

it("reads the files of every show at once, however many there are", async () => {
  const ids = Array.from({ length: 50 }, (_, index) => `film-${index}`);
  const counted = countQueries(
    await seedShows(ids, [ids.slice(0, 30).map(file), ids.slice(30).map(file)]),
  );

  await loadProgrammingAssignments(counted.db, channelFixture.id);

  // The shows, their members, and the files.
  expect(counted.count()).toBe(3);
});

it("fails on a file the catalog no longer holds instead of leaving it out", async () => {
  const db = await seedShows(["a", "b"], [[file("a"), file("b")]]);
  await sql`pragma foreign_keys = off`.execute(db);
  await db.deleteFrom("media_items").where("id", "=", "b").execute();

  await expect(
    loadProgrammingAssignments(db, channelFixture.id),
  ).rejects.toThrow("no result");
});
