import { afterEach, describe, expect, it } from "vitest";

import {
  collectionSource,
  itemSource,
} from "../../testing/assignment-bodies.js";
import {
  collectionFixture,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { readQueryPlans } from "../../testing/query-plans.js";
import { insertMixedAssignment } from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import type { MemberSource } from "../contracts.js";
import { findMemberAssigned, findUnknownMember } from "./assignment-members.js";

afterEach(cleanUpTestEnvironment);

const KNOWN_COLLECTION = collectionSource(collectionFixture.id);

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
      findUnknownMember(counted.db, ids.map(itemSource)),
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
    const known = [itemSource("spot"), KNOWN_COLLECTION];
    const lostFile = itemSource("lost-file");
    const lostCollection = collectionSource("lost-collection");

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
      findUnknownMember(db, [
        ...known,
        itemSource("z-lost"),
        itemSource("a-lost"),
      ]),
    ).resolves.toEqual({ kind: "unknown_media_item", mediaItemId: "z-lost" });
  });
});

describe("findMemberAssigned", () => {
  // Two channels, the first with a show of the collection and one of files.
  async function setupShows(itemIds: string[]) {
    const db = await setup(itemIds);
    await db
      .insertInto("channels")
      .values([
        channelFixture,
        { ...channelFixture, id: "other-channel", number: "70" },
      ])
      .execute();
    await insertMixedAssignment(db, "series", [KNOWN_COLLECTION]);
    await insertMixedAssignment(db, "films", itemIds.map(itemSource));
    return db;
  }

  it("names the first member already playing in the order given, whichever kind it is", async () => {
    const db = await setupShows(["film-a", "film-b"]);
    const find = (members: MemberSource[]) =>
      findMemberAssigned(db, channelFixture.id, members);

    await expect(
      find([
        itemSource("new"),
        itemSource("film-b"),
        KNOWN_COLLECTION,
        itemSource("film-a"),
      ]),
    ).resolves.toEqual({
      kind: "member_assigned",
      member: itemSource("film-b"),
      assignmentId: "films",
    });
    await expect(
      find([KNOWN_COLLECTION, itemSource("film-a")]),
    ).resolves.toEqual({
      kind: "member_assigned",
      member: KNOWN_COLLECTION,
      assignmentId: "series",
    });
  });

  it("allows members of the show being saved, of another channel, and of the other kind", async () => {
    const db = await setupShows(["film-a"]);

    await expect(
      findMemberAssigned(
        db,
        channelFixture.id,
        [itemSource("film-a")],
        "films",
      ),
    ).resolves.toBeUndefined();
    await expect(
      findMemberAssigned(db, "other-channel", [itemSource("film-a")]),
    ).resolves.toBeUndefined();
    await expect(
      findMemberAssigned(db, channelFixture.id, [collectionSource("film-a")]),
    ).resolves.toBeUndefined();
  });

  it("asks about all members of a kind at once", async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `film-${index}`);
    const counted = countQueries(await setupShows(ids));

    await findMemberAssigned(
      counted.db,
      channelFixture.id,
      [KNOWN_COLLECTION, ...ids.map(itemSource)],
      "films",
    );

    expect(counted.count()).toBe(2);
  });

  it("reads only the members asked about, however many the channel plays", async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `film-${index}`);
    const counted = countQueries(await setupShows(ids));

    await findMemberAssigned(counted.db, channelFixture.id, [
      itemSource("film-7"),
    ]);

    expect(counted.rows()).toBe(1);
  });

  it("finds each member by index instead of walking the channel's", async () => {
    const plans = await readQueryPlans(await setup([]), (db) =>
      findMemberAssigned(
        db,
        channelFixture.id,
        [itemSource("film"), KNOWN_COLLECTION],
        "films",
      ),
    );

    expect(plans.map(([search]) => search)).toEqual([
      expect.stringMatching(/\(channel_id=\? AND media_item_id=\?\)$/),
      expect.stringMatching(/\(channel_id=\? AND media_collection_id=\?\)$/),
    ]);
  });
});
