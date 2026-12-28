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
  findItemsWithUnreadChapters,
} from "./media-chapters.js";

afterEach(cleanUpTestEnvironment);

describe("findItemsWithUnreadChapters", () => {
  it("lists only cataloged, readable items whose chapters were never read", async () => {
    const { db } = await openTestDatabase();
    await db.insertInto("media_roots").values(rootFixture).execute();
    await db
      .insertInto("media_items")
      .values([
        titledItemFixture("unread"),
        titledItemFixture("other-version", { chapters_version: 0 }),
        titledItemFixture("read", { chapters_version: CHAPTERS_VERSION }),
        titledItemFixture("missing", { status: "missing" }),
        titledItemFixture("failed", {
          status: "probe_failed",
          probe_error: "ffprobe failed",
        }),
        titledItemFixture("removed", { removed_at: FIXTURE_TIME }),
      ])
      .execute();

    await expect(findItemsWithUnreadChapters(db)).resolves.toEqual([
      "other-version",
      "unread",
    ]);
  });
});
