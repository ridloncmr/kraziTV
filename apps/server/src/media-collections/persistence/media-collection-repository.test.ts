import { afterEach, describe, expect, it } from "vitest";

import type { KraziDatabase } from "../../database/database.js";
import {
  FIXTURE_TIME,
  insertTitledItems,
  itemFixture,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { MediaCollectionRepository } from "./media-collection-repository.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { sequentialIds } from "../../testing/record-sources.js";
import { insertCollectionAssignment } from "../../testing/schedule-fixtures.js";

afterEach(cleanUpTestEnvironment);

// Seeds one available, one missing, and one probe-failed item so membership can mix statuses.
async function seedCatalog(database: KraziDatabase): Promise<void> {
  await database.db.insertInto("media_roots").values(rootFixture).execute();
  await database.db
    .insertInto("media_items")
    .values([
      {
        ...itemFixture,
        id: "item-a",
        path_key: "/media/movies/a.mkv",
        title: "A",
      },
      {
        ...itemFixture,
        id: "item-b",
        path_key: "/media/movies/b.mkv",
        title: "B",
        status: "missing",
      },
      {
        ...itemFixture,
        id: "item-c",
        path_key: "/media/movies/c.mkv",
        title: "C",
        status: "probe_failed",
        duration_ms: null,
        has_audio: null,
        probe_error: "unreadable",
      },
    ])
    .execute();
}

// Creates a repository with a controllable clock and sequential IDs over a seeded database.
function createRepository(database: KraziDatabase) {
  const clock = { now: FIXTURE_TIME };
  const repository = new MediaCollectionRepository(database.db, {
    createId: sequentialIds("collection"),
    now: () => clock.now,
  });
  return { repository, clock };
}

// Opens a fresh migrated database with the seeded catalog and a deterministic repository.
async function setup() {
  const dataDirectory = await createTemporaryDirectory();
  const database = await openTestDatabase(dataDirectory);
  await seedCatalog(database);
  return { database, dataDirectory, ...createRepository(database) };
}

describe("MediaCollectionRepository", () => {
  it("creates an empty collection", async () => {
    const { repository } = await setup();

    await expect(repository.create("Halloween")).resolves.toEqual({
      kind: "created",
      collection: {
        id: "collection-001",
        name: "Halloween",
        maintenanceMode: "manual",
        criterion: null,
        criterionLabel: null,
        maintainedAt: null,
        maintenanceError: null,
        maintenanceIncomplete: null,
        createdAt: FIXTURE_TIME,
        updatedAt: FIXTURE_TIME,
      },
    });
    await expect(repository.listMembers("collection-001")).resolves.toEqual([]);
  });

  it("creates a collection with members in request order, including unavailable items", async () => {
    const { repository } = await setup();

    await repository.create("Mixed", ["item-c", "item-a", "item-b"]);

    await expect(repository.listMembers("collection-001")).resolves.toEqual([
      {
        position: 0,
        mediaItemId: "item-c",
        title: "C",
        path: "/media/movies/example.mkv",
        status: "probe_failed",
        durationMs: null,
        clipType: "show",
      },
      {
        position: 1,
        mediaItemId: "item-a",
        title: "A",
        path: "/media/movies/example.mkv",
        status: "available",
        durationMs: 7_200_000,
        clipType: "show",
      },
      {
        position: 2,
        mediaItemId: "item-b",
        title: "B",
        path: "/media/movies/example.mkv",
        status: "missing",
        durationMs: 7_200_000,
        clipType: "show",
      },
    ]);
  });

  it("rejects creation naming unknown items and stores nothing", async () => {
    const { repository } = await setup();

    await expect(
      repository.create("Bad", ["item-a", "ghost-2", "ghost-1"]),
    ).resolves.toEqual({
      kind: "unknown_media_items",
      mediaItemIds: ["ghost-2", "ghost-1"],
    });
    await expect(repository.list()).resolves.toEqual([]);
  });

  it("lists collections by case-folded name, then ID", async () => {
    const { repository } = await setup();
    await repository.create("beta");
    await repository.create("Alpha");
    await repository.create("alpha");
    await repository.create("Écran");
    await repository.create("Zulu");

    const names = (await repository.list()).map(
      ({ id, name }) => `${name}:${id}`,
    );

    expect(names).toEqual([
      "Alpha:collection-002",
      "alpha:collection-003",
      "beta:collection-001",
      "Écran:collection-004",
      "Zulu:collection-005",
    ]);
  });

  it("finds a collection by ID and returns undefined for unknown IDs", async () => {
    const { repository } = await setup();
    await repository.create("Movies");

    await expect(repository.findById("collection-001")).resolves.toMatchObject({
      id: "collection-001",
      name: "Movies",
    });
    await expect(repository.findById("unknown")).resolves.toBeUndefined();
  });

  it("renames a collection and advances only updatedAt", async () => {
    const { repository, clock } = await setup();
    await repository.create("Old");
    clock.now = FIXTURE_TIME + 1_000;

    await expect(repository.rename("collection-001", "New")).resolves.toEqual({
      id: "collection-001",
      name: "New",
      maintenanceMode: "manual",
      criterion: null,
      criterionLabel: null,
      maintainedAt: null,
      maintenanceError: null,
      maintenanceIncomplete: null,
      createdAt: FIXTURE_TIME,
      updatedAt: FIXTURE_TIME + 1_000,
    });
    await expect(repository.rename("unknown", "New")).resolves.toBeUndefined();
  });

  it("deletes a collection with its membership but not its media items", async () => {
    const { repository, database } = await setup();
    await repository.create("Doomed", ["item-a", "item-b"]);

    await expect(repository.delete("collection-001")).resolves.toEqual({
      kind: "deleted",
    });
    await expect(repository.delete("collection-001")).resolves.toEqual({
      kind: "not_found",
    });

    await expect(
      repository.findById("collection-001"),
    ).resolves.toBeUndefined();
    await expect(
      database.db.selectFrom("media_collection_items").selectAll().execute(),
    ).resolves.toEqual([]);
    await expect(
      database.db.selectFrom("media_items").selectAll().execute(),
    ).resolves.toHaveLength(3);
  });

  it("refuses to delete a collection a programming block uses and names its channels", async () => {
    const { repository, database } = await setup();
    await repository.create("In Use", ["item-a"]);
    await database.db
      .insertInto("channels")
      .values([
        channelFixture,
        { ...channelFixture, id: "channel-second", number: "70" },
      ])
      .execute();
    await insertCollectionAssignment(database.db, {
      mediaCollectionId: "collection-001",
    });
    await insertCollectionAssignment(database.db, {
      id: "assignment-second",
      channelId: "channel-second",
      mediaCollectionId: "collection-001",
    });

    await expect(repository.delete("collection-001")).resolves.toEqual({
      kind: "in_use",
      channelIds: [channelFixture.id, "channel-second"],
      reservations: [],
    });
    await expect(repository.listMembers("collection-001")).resolves.toEqual([
      expect.objectContaining({ mediaItemId: "item-a" }),
    ]);
  });

  it("returns undefined members for an unknown collection", async () => {
    const { repository } = await setup();

    await expect(repository.listMembers("unknown")).resolves.toBeUndefined();
  });

  it("throws on duplicate members at creation and stores nothing", async () => {
    const { repository } = await setup();

    await expect(
      repository.create("Dupes", ["item-a", "item-a"]),
    ).rejects.toThrow(/unique constraint/i);

    await expect(repository.list()).resolves.toEqual([]);
  });

  it("stores large memberships beyond SQLite's bound-parameter limit", async () => {
    const { repository, database } = await setup();
    const ids = Array.from(
      { length: 9_000 },
      (_, index) => `bulk-${String(index).padStart(5, "0")}`,
    );
    await insertTitledItems(database.db, ids);

    await expect(repository.create("Bulk", ids)).resolves.toMatchObject({
      kind: "created",
    });
    const members = await repository.listMembers("collection-001");
    expect(members).toHaveLength(9_000);
    expect(members?.at(-1)).toMatchObject({
      position: 8_999,
      mediaItemId: "bulk-08999",
    });
  });

  it("keeps collections and member order after closing and reopening the database", async () => {
    const { repository, database, dataDirectory } = await setup();
    await repository.create("Persistent", ["item-c", "item-a"]);
    await database.close();

    const reopened = await openTestDatabase(dataDirectory);
    const { repository: reopenedRepository } = createRepository(reopened);

    await expect(reopenedRepository.list()).resolves.toMatchObject([
      { id: "collection-001", name: "Persistent" },
    ]);
    const members = await reopenedRepository.listMembers("collection-001");
    expect(members?.map(({ mediaItemId }) => mediaItemId)).toEqual([
      "item-c",
      "item-a",
    ]);
  });
});
