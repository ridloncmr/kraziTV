import { afterEach, describe, expect, it } from "vitest";

import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import { ScheduleService } from "../../schedules/schedule-service.js";
import { itemFixtureAt, rootFixture } from "../../testing/catalog-fixtures.js";
import { namedGroup } from "../../testing/clip-type-suggestions.js";
import { windowsRootFixture } from "../../testing/folder-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { recordingLog } from "../../testing/recording-log.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { ClipTypeSuggestionRepository } from "./clip-type-suggestion-repository.js";

afterEach(cleanUpTestEnvironment);

it("knows a Windows folder by any casing of its name", async () => {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(windowsRootFixture).execute();
  await db
    .insertInto("media_items")
    .values(
      ["ADS\\a.mkv", "ads\\New\\b.mkv"].map((name) => {
        const path = `${windowsRootFixture.path}\\${name}`;
        return itemFixtureAt(name, path, {
          media_root_id: windowsRootFixture.id,
          path_key: path.toLowerCase(),
        });
      }),
    )
    .execute();
  const suggestions = new ClipTypeSuggestionRepository(db, Date.now, "win32");
  const page = await suggestions.list(50, 0);
  expect(page).toMatchObject({
    total: 2,
    groups: [{ fileCount: 2 }],
  });

  await expect(
    new ScheduleService(db).applyInputChange(
      recordingLog(),
      "clip_types_changed",
      suggestions.acceptChange({
        fingerprint: page.fingerprint,
        selections: [
          namedGroup(`${windowsRootFixture.path}\\Ads`, {
            mediaRootId: windowsRootFixture.id,
          }),
        ],
      }),
    ),
  ).resolves.toBe(2);

  await expect(
    db
      .selectFrom("media_items")
      .select(["effective_clip_type", "clip_type"])
      .execute(),
  ).resolves.toEqual(
    Array(2).fill({ effective_clip_type: "commercial", clip_type: null }),
  );
});

it("reaches no whole group from a list read before its Windows folder was respelled", async () => {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(windowsRootFixture).execute();
  const folder = `${windowsRootFixture.path}\\Ads`;
  await db
    .insertInto("media_items")
    .values(
      ["kept", "other"].map((id) =>
        itemFixtureAt(id, `${folder}\\${id}.mkv`, {
          media_root_id: windowsRootFixture.id,
          path_key: `${folder}\\${id}.mkv`.toLowerCase(),
        }),
      ),
    )
    .execute();
  const suggestions = new ClipTypeSuggestionRepository(db, Date.now, "win32");
  const { fingerprint } = await suggestions.list(50, 0);
  // A scan keeps each file's ID and key, and stores the path as it is now.
  const respelled = `${windowsRootFixture.path}\\ads`;
  for (const id of ["kept", "other"]) {
    await db
      .updateTable("media_items")
      .set({ path: `${respelled}\\${id}.mkv` })
      .where("id", "=", id)
      .execute();
  }

  // Both spellings name one group, and the second would take the kept file too.
  const root = { mediaRootId: windowsRootFixture.id };
  await expect(
    suggestions.decline({
      fingerprint,
      selections: [
        { ...namedGroup(folder, root), exceptMediaItemIds: ["kept"] },
        namedGroup(respelled, root),
      ],
    }),
  ).resolves.toBe(0);
});

it("lists what stood before or after an accept made meanwhile, never between", async () => {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  // More than two pages of the read.
  const files = Array.from({ length: 4_001 }, (_, index) =>
    itemFixtureAt(`item-${index}`, `${rootFixture.path}/Ads/${index}.mkv`),
  );
  for (const chunk of parameterChunks(files)) {
    await db.insertInto("media_items").values(chunk).execute();
  }
  const { fingerprint } = await new ClipTypeSuggestionRepository(db).list(1, 0);
  let accepted: Promise<number> | undefined;
  let pages = 0;
  // Accepts in the other window once the list has read its first page.
  const { db: watched } = countQueries(db, () => {
    pages += 1;
    if (pages < 2) return;
    accepted ??= new ScheduleService(db).applyInputChange(
      recordingLog(),
      "clip_types_changed",
      new ClipTypeSuggestionRepository(db).acceptChange({
        fingerprint,
        selections: [namedGroup(`${rootFixture.path}/Ads`)],
      }),
    );
  });

  const { total } = await new ClipTypeSuggestionRepository(watched).list(1, 0);

  expect([0, 4_001]).toContain(total);
  await expect(accepted).resolves.toBe(4_001);
});

describe("a library of 20,000 files", () => {
  it("lets the server do other work while it is counted, listed, and accepted", async () => {
    const { db } = await openTestDatabase();
    await db.insertInto("media_roots").values(rootFixture).execute();
    const rows = Array.from({ length: 20_000 }, (_, index) => {
      const show = `${rootFixture.path}/Show ${Math.floor(index / 40)}`;
      return itemFixtureAt(
        `item-${index}`,
        index % 2 === 0
          ? `${show}/Season 1/s01e${index % 40}.mkv`
          : `${show}/${index % 80 < 40 ? "Extras" : "Promos"}/${index}.mkv`,
      );
    });
    await db.transaction().execute(async (trx) => {
      for (const chunk of parameterChunks(rows)) {
        await trx.insertInto("media_items").values(chunk).execute();
      }
    });
    // The most statements run without the event loop getting a turn between.
    let sinceTurn = 0;
    let mostInOneTurn = 0;
    const counter = countQueries(db, () => {
      sinceTurn += 1;
      mostInOneTurn = Math.max(mostInOneTurn, sinceTurn);
      setImmediate(() => void (sinceTurn = 0));
    });
    const suggestions = new ClipTypeSuggestionRepository(counter.db);

    const page = await suggestions.list(20_000, 0);
    expect(page.total).toBe(10_000);
    expect(page.groups).toHaveLength(500);
    expect(counter.count()).toBeGreaterThan(5);
    expect(mostInOneTurn).toBe(1);

    await expect(
      new ScheduleService(counter.db).applyInputChange(
        recordingLog(),
        "clip_types_changed",
        suggestions.acceptChange({
          fingerprint: page.fingerprint,
          selections: page.groups,
        }),
      ),
    ).resolves.toBe(10_000);

    await expect(suggestions.list(1, 0)).resolves.toMatchObject({
      groups: [],
      total: 0,
    });
    // Reading a chunk of files and writing its types is one turn's work, and no
    // statement is run per folder.
    expect(mostInOneTurn).toBeLessThan(10);
    expect(counter.count()).toBeLessThan(150);
  });
});
