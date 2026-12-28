import type { Insertable } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { MediaItemTable } from "../../database/schema/media-item-table.js";
import {
  animeRootFixture,
  itemFixtureAt,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { MediaItemRepository } from "./media-item-repository.js";

afterEach(cleanUpTestEnvironment);

const ROOT = rootFixture.path;

// Files three levels deep, inserted out of order, each its own ID. "TV" and
// "TV Shows" share a name prefix, and so does the root file "TV.mkv".
const LIBRARY = [
  "zoo.mkv",
  "TV Shows/Weeds/Season 1/s01e02.mkv",
  "TV/pilot.mkv",
  "TV Shows/Weeds/Season 1/s01e01.mkv",
  "TV Shows/Weeds/Specials/christmas.mkv",
  "TV Shows/Weeds/trailer.mkv",
  "TV Shows/Firefly/s01e01.mkv",
  "TV.mkv",
  "Ads/cola.mp4",
].map((path) => itemFixtureAt(path, `${ROOT}/${path}`));

async function setup(items: Insertable<MediaItemTable>[]) {
  const { db } = await openTestDatabase();
  await db
    .insertInto("media_roots")
    .values([rootFixture, animeRootFixture])
    .execute();
  if (items.length > 0) {
    await db.insertInto("media_items").values(items).execute();
  }
  return { db, repository: new MediaItemRepository(db) };
}

// One page of a folder as short strings: "name/ count" per folder, then file IDs.
async function level(
  repository: MediaItemRepository,
  path: string,
  limit = 50,
  offset = 0,
) {
  const result = await repository.listFolder(
    { mediaRootId: rootFixture.id, path },
    limit,
    offset,
  );
  if (result.kind !== "listed") return result.kind;
  const { folders, items, total } = result.page;
  return {
    rows: [
      ...folders.map(({ name, itemCount }) => `${name}/ ${itemCount}`),
      ...items.map((item) => item.id),
    ],
    total,
  };
}

// The IDs the catalog listing keeps for a folder filter.
async function idsBelow(
  repository: MediaItemRepository,
  path: string,
  mediaRootId = rootFixture.id,
) {
  const { items, total } = await repository.list({
    search: "",
    limit: 50,
    offset: 0,
    filter: { folder: { mediaRootId, path } },
  });
  expect(total).toBe(items.length);
  return items.map((item) => item.id);
}

describe("MediaItemRepository.listFolder", () => {
  it("lists one level at a time, folders first", async () => {
    const { repository } = await setup(LIBRARY);

    expect(await level(repository, ROOT)).toEqual({
      rows: ["Ads/ 1", "TV/ 1", "TV Shows/ 5", "TV.mkv", "zoo.mkv"],
      total: 5,
    });
    expect(await level(repository, `${ROOT}/TV Shows/`)).toEqual({
      rows: ["Firefly/ 1", "Weeds/ 4"],
      total: 2,
    });
    expect(await level(repository, `${ROOT}/TV Shows/Weeds`)).toEqual({
      rows: ["Season 1/ 2", "Specials/ 1", "TV Shows/Weeds/trailer.mkv"],
      total: 3,
    });
    expect(await level(repository, `${ROOT}/TV`)).toEqual({
      rows: ["TV/pilot.mkv"],
      total: 1,
    });
  });

  it("counts for every folder exactly the files the folder filter keeps below it", async () => {
    const { repository } = await setup(LIBRARY);
    const open = [ROOT];
    let checked = 0;

    for (let path = open.pop(); path !== undefined; path = open.pop()) {
      const result = await repository.listFolder(
        { mediaRootId: rootFixture.id, path },
        50,
        0,
      );
      if (result.kind !== "listed") throw new Error(`${path} was not listed`);
      for (const folder of result.page.folders) {
        const prefix = `${folder.path}/`.slice(ROOT.length + 1);
        const below = LIBRARY.map(({ id }) => id)
          .filter((id) => id.startsWith(prefix))
          .sort();
        expect(await idsBelow(repository, folder.path)).toEqual(below);
        expect(folder.itemCount).toBe(below.length);
        open.push(folder.path);
        checked += 1;
      }
    }
    expect(checked).toBe(7);
  });

  it.each([1, 2, 3, 4])(
    "pages from folders into files without a repeat or a gap, %i at a time",
    async (limit) => {
      const { repository } = await setup(LIBRARY);
      const seen: string[] = [];

      for (let offset = 0; offset < 5; offset += limit) {
        const page = await level(repository, ROOT, limit, offset);
        if (typeof page === "string") throw new Error(page);
        expect(page.total).toBe(5);
        seen.push(...page.rows);
      }

      expect(seen).toEqual([
        "Ads/ 1",
        "TV/ 1",
        "TV Shows/ 5",
        "TV.mkv",
        "zoo.mkv",
      ]);
    },
  );

  it("neither counts nor lists removed files, and drops a folder left empty", async () => {
    const { db, repository } = await setup(LIBRARY);
    await db
      .updateTable("media_items")
      .set({ removed_at: 1 })
      .where("id", "in", [
        "TV Shows/Weeds/Season 1/s01e01.mkv",
        "Ads/cola.mp4",
        "zoo.mkv",
      ])
      .execute();

    expect(await level(repository, ROOT)).toEqual({
      rows: ["TV/ 1", "TV Shows/ 4", "TV.mkv"],
      total: 3,
    });
    expect(await level(repository, `${ROOT}/Ads`)).toBe("folder_not_found");
  });

  it("keeps folders apart by case on a case-sensitive host, and by root", async () => {
    const { db } = await setup([
      itemFixtureAt("upper", `${ROOT}/Ads/a.mp4`),
      itemFixtureAt("lower", `${ROOT}/ads/b.mp4`),
      itemFixtureAt("other-root", "/media/anime/Ads/c.mp4", {
        media_root_id: animeRootFixture.id,
      }),
    ]);
    const repository = new MediaItemRepository(db, "posix");

    expect(await level(repository, ROOT)).toEqual({
      rows: ["Ads/ 1", "ads/ 1"],
      total: 2,
    });
  });

  it("groups a Windows root's paths that differ only in case, named from the path", async () => {
    const { db } = await setup([]);
    await db
      .insertInto("media_roots")
      .values({
        ...rootFixture,
        id: "windows",
        path: "D:\\Média 📺",
        path_key: "d:\\média 📺",
      })
      .execute();
    const paths = [
      "D:\\Média 📺\\TV Shows\\Weeds\\a.mkv",
      "D:\\Média 📺\\tv shows\\WEEDS\\b.mkv",
      "D:\\Média 📺\\TV\\c.mkv",
    ];
    await db
      .insertInto("media_items")
      .values(
        paths.map((path) =>
          itemFixtureAt(path, path, {
            media_root_id: "windows",
            path_key: path.toLowerCase(),
          }),
        ),
      )
      .execute();
    const repository = new MediaItemRepository(db, "win32");
    const open = (path: string) =>
      repository.listFolder({ mediaRootId: "windows", path }, 50, 0);

    expect(await open("D:\\Média 📺")).toMatchObject({
      page: {
        folders: [
          { name: "TV", path: "D:\\Média 📺\\TV", itemCount: 1 },
          {
            name: "TV Shows",
            path: "D:\\Média 📺\\TV Shows",
            itemCount: 2,
          },
        ],
        items: [],
        total: 2,
      },
    });
    expect(await open("d:/média 📺/TV SHOWS")).toMatchObject({
      page: { folders: [{ name: "Weeds", itemCount: 2 }], total: 1 },
    });
    expect(
      await idsBelow(repository, "D:\\MÉDIA 📺\\tv shows", "windows"),
    ).toEqual(paths.slice(0, 2));
  });
});

describe("the folder filter", () => {
  it("matches nothing for a folder outside its root or an unknown root", async () => {
    const { repository } = await setup(LIBRARY);

    expect(await idsBelow(repository, "/media/anime")).toEqual([]);
    expect(await idsBelow(repository, "TV Shows")).toEqual([]);
    expect(await idsBelow(repository, ROOT, "unknown")).toEqual([]);
  });
});
