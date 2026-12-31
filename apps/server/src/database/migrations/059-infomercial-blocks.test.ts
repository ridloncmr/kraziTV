import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import {
  collectionFixture,
  itemFixture,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  channelFixture,
  programmingBlockFixture,
} from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { infomercialBlocksMigration } from "./059-infomercial-blocks.js";

afterEach(cleanUpTestEnvironment);

describe("059_infomercial_blocks", () => {
  it("reads a block stored before it as a turn, whose show may be gone, and changes nothing else", async () => {
    const { db } = await openTestDatabase();
    await db.insertInto("channels").values(channelFixture).execute();
    await db.insertInto("media_roots").values(rootFixture).execute();
    await db.insertInto("media_items").values(itemFixture).execute();
    await db
      .insertInto("media_collections")
      .values(collectionFixture)
      .execute();
    await db
      .insertInto("programming_blocks")
      .values(programmingBlockFixture)
      .execute();
    const legacy = db as Kysely<unknown>;
    const read = () =>
      db.selectFrom("programming_blocks").selectAll().executeTakeFirstOrThrow();
    const mark = (value: number) =>
      db
        .updateTable("programming_blocks")
        .set({ infomercial_window: value })
        .execute();

    await infomercialBlocksMigration.down?.(legacy);
    const before = await read();
    expect(before).not.toHaveProperty("infomercial_window");
    await infomercialBlocksMigration.up(legacy);

    await expect(read()).resolves.toEqual({ ...before, infomercial_window: 0 });
    await mark(1);
    await expect(read()).resolves.toMatchObject({ infomercial_window: 1 });
    await expect(mark(2)).rejects.toThrow(/infomercial_window_boolean/);
  });
});
