import { afterEach, describe, expect, it } from "vitest";

import {
  animeRootFixture,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { PROBE_RESULT } from "../../testing/discovery-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { SavedProbeRepository } from "./saved-probe-repository.js";

afterEach(cleanUpTestEnvironment);

/** Opens a database with two roots and one saved probe on the first. */
async function setup() {
  const { db } = await openTestDatabase();
  await db
    .insertInto("media_roots")
    .values([rootFixture, animeRootFixture])
    .execute();
  const saved = new SavedProbeRepository(db);
  await saved.save(rootFixture.id, [{ pathKey: "a", result: PROBE_RESULT }]);
  return { db, saved };
}

describe("SavedProbeRepository", () => {
  it("reads back whole results for their own root, newest per file", async () => {
    const { saved } = await setup();
    const newer = { ...PROBE_RESULT, durationMs: 5_000 };
    await saved.save(rootFixture.id, [
      { pathKey: "a", result: newer },
      { pathKey: "b", result: PROBE_RESULT },
    ]);

    await expect(saved.find(rootFixture.id)).resolves.toEqual(
      new Map([
        ["a", newer],
        ["b", PROBE_RESULT],
      ]),
    );
    await expect(saved.find(animeRootFixture.id)).resolves.toEqual(new Map());
  });

  it("leaves out results from another facts version", async () => {
    const { db, saved } = await setup();
    await db
      .updateTable("saved_probes")
      .set({ source_facts_version: 0 })
      .execute();

    await expect(saved.find(rootFixture.id)).resolves.toEqual(new Map());
  });

  it("reads a result saved before chapters were read as not having them yet", async () => {
    const { db, saved } = await setup();
    const { chapters: _, ...older } = PROBE_RESULT;
    await db
      .updateTable("saved_probes")
      .set({ result: JSON.stringify(older) })
      .execute();

    await expect(saved.find(rootFixture.id)).resolves.toEqual(
      new Map([["a", { ...older, chapters: null }]]),
    );
  });

  it("forgets a root's results with the root", async () => {
    const { db, saved } = await setup();
    await db
      .deleteFrom("media_roots")
      .where("id", "=", rootFixture.id)
      .execute();

    await expect(saved.find(rootFixture.id)).resolves.toEqual(new Map());
  });
});
