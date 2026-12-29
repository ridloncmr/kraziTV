import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../schema/database-schema.js";
import { itemFixture, rootFixture } from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { bumperDirectionMigration } from "./053-bumper-direction.js";

afterEach(cleanUpTestEnvironment);

/** Opens a database holding one file. */
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_items").values(itemFixture).execute();
  return { db };
}

function readDirections(db: Kysely<DatabaseSchema>) {
  return db.selectFrom("media_items").select("bumper_direction").execute();
}

describe("053_bumper_direction", () => {
  it("lets every existing file serve either way", async () => {
    const { db } = await setup();
    const legacy = db as Kysely<unknown>;
    await db
      .updateTable("media_items")
      .set({ bumper_direction: "out" })
      .execute();
    await bumperDirectionMigration.down?.(legacy);

    await bumperDirectionMigration.up(legacy);

    await expect(readDirections(db)).resolves.toEqual([
      { bumper_direction: null },
    ]);
  });

  it("holds out, in, or nothing, and refuses anything else", async () => {
    const { db } = await setup();
    const set = (direction: "out" | "in" | null) =>
      db
        .updateTable("media_items")
        .set({ bumper_direction: direction })
        .execute();

    for (const direction of ["out", "in", null] as const) {
      await set(direction);
      await expect(readDirections(db)).resolves.toEqual([
        { bumper_direction: direction },
      ]);
    }
    // Typed as known, since it deliberately breaks the column.
    for (const unknown of ["either", ""] as unknown as "in"[]) {
      await expect(set(unknown)).rejects.toThrow(/constraint/);
    }
  });
});
