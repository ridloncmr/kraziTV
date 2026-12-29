import { afterEach, describe, expect, it } from "vitest";

import {
  collectionFixture,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import type { MemberSource } from "../contracts.js";
import { findUnknownMember } from "./assignment-members.js";

afterEach(cleanUpTestEnvironment);

const KNOWN_COLLECTION = collection(collectionFixture.id);

function file(mediaItemId: string): MemberSource {
  return { kind: "media_item", mediaItemId };
}

function collection(mediaCollectionId: string): MemberSource {
  return { kind: "collection", mediaCollectionId };
}

// A catalog of one collection and the named files.
async function setup(itemIds: string[]) {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_collections").values(collectionFixture).execute();
  await insertTitledItems(db, itemIds);
  return db;
}

describe("findUnknownMember", () => {
  it("asks the catalog about all files at once", async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `spot-${index}`);
    const counted = countQueries(await setup(ids));

    await expect(
      findUnknownMember(counted.db, ids.map(file)),
    ).resolves.toBeUndefined();

    expect(counted.count()).toBe(1);
  });

  it("reads no files for collections alone", async () => {
    const counted = countQueries(await setup([]));

    await expect(
      findUnknownMember(counted.db, [KNOWN_COLLECTION]),
    ).resolves.toBeUndefined();

    expect(counted.count()).toBe(1);
  });

  it("names the first unknown member in the order given, whichever kind it is", async () => {
    const db = await setup(["spot"]);
    const known = [file("spot"), KNOWN_COLLECTION];
    const lostFile = file("lost-file");
    const lostCollection = collection("lost-collection");

    await expect(
      findUnknownMember(db, [...known, lostFile, lostCollection]),
    ).resolves.toEqual({
      kind: "unknown_media_item",
      mediaItemId: "lost-file",
    });
    await expect(
      findUnknownMember(db, [...known, lostCollection, lostFile]),
    ).resolves.toEqual({
      kind: "unknown_collection",
      mediaCollectionId: "lost-collection",
    });
    await expect(
      findUnknownMember(db, [...known, file("z-lost"), file("a-lost")]),
    ).resolves.toEqual({ kind: "unknown_media_item", mediaItemId: "z-lost" });
  });
});
