import { afterEach, describe, expect, it } from "vitest";

import { replaceBucket } from "../../testing/bucket-fixtures.js";
import {
  collectionFixture,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import type { BucketMember } from "../contracts.js";
import { findChannelsWithCommercials } from "./find-channels-with-commercials.js";

afterEach(cleanUpTestEnvironment);

const COLLECTION: BucketMember = {
  source: { kind: "collection", mediaCollectionId: collectionFixture.id },
  hours: null,
};
const SPOT: BucketMember = {
  source: { kind: "media_item", mediaItemId: "spot" },
  hours: null,
};

describe("findChannelsWithCommercials", () => {
  it("lists each channel whose Commercials bucket holds something, once", async () => {
    const { db } = await openTestDatabase();
    await db
      .insertInto("channels")
      .values(
        ["both", "empty", "file", "filler"].map((id, index) => ({
          ...channelFixture,
          id,
          number: String(index + 1),
        })),
      )
      .execute();
    await db.insertInto("media_roots").values(rootFixture).execute();
    await db
      .insertInto("media_collections")
      .values(collectionFixture)
      .execute();
    await insertTitledItems(db, ["spot"]);
    await expect(findChannelsWithCommercials(db)).resolves.toEqual([]);

    await replaceBucket(db, "file", "commercial", [SPOT]);
    await replaceBucket(db, "both", "commercial", [COLLECTION, SPOT]);
    await replaceBucket(db, "filler", "filler", [COLLECTION]);
    await expect(findChannelsWithCommercials(db)).resolves.toEqual([
      "both",
      "file",
    ]);

    await replaceBucket(db, "file", "commercial", []);
    await expect(findChannelsWithCommercials(db)).resolves.toEqual(["both"]);
  });
});
