import { resolveClipType, type PathPlatform } from "@krazitv/media";
import { sql, type Insertable, type Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { MediaItemTable } from "../../database/schema/media-item-table.js";
import type { MediaRootTable } from "../../database/schema/media-root-table.js";
import { MediaItemRepository } from "../../media-items/persistence/media-item-repository.js";
import {
  animeRootFixture,
  insertTitledItems,
  itemFixtureAt,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { clipTypeWriter } from "../../testing/clip-type-writer.js";
import {
  THREE_LEVEL_LIBRARY,
  WINDOWS_LIBRARY,
  windowsRootFixture,
} from "../../testing/folder-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const ROOT = rootFixture.path;
const SPECIAL = "TV Shows/Weeds/Specials/christmas.mkv";

/** Opens a database holding one root and its files, seen as a server on `platform`. */
async function setup(
  items: Insertable<MediaItemTable>[] = THREE_LEVEL_LIBRARY,
  root: Insertable<MediaRootTable> = rootFixture,
  platform: PathPlatform = "posix",
) {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values([root, animeRootFixture]).execute();
  if (items.length > 0) {
    await db.insertInto("media_items").values(items).execute();
  }
  return { db, clipTypes: clipTypeWriter(db, platform) };
}

/** A folder of rootFixture by its path below the root. */
function folder(path: string) {
  return { mediaRootId: rootFixture.id, path: `${ROOT}/${path}` };
}

/** The effective type of every file that is not a show, by file ID. */
async function typed(db: Kysely<DatabaseSchema>) {
  const rows = await db
    .selectFrom("media_items")
    .select(["id", "effective_clip_type"])
    .where("effective_clip_type", "!=", "show")
    .execute();
  return Object.fromEntries(
    rows.map((row) => [row.id, row.effective_clip_type]),
  );
}

describe("ClipTypeRepository.setFolderType", () => {
  it("reaches every level below the folder and no file outside it", async () => {
    const { db, clipTypes } = await setup();

    await expect(
      clipTypes.setFolderType(folder("TV Shows"), "commercial"),
    ).resolves.toEqual({ kind: "saved", changedItemCount: 5 });

    await expect(typed(db)).resolves.toEqual(
      Object.fromEntries(
        THREE_LEVEL_LIBRARY.filter(({ id }) => id.startsWith("TV Shows/")).map(
          ({ id }) => [id, "commercial"],
        ),
      ),
    );
  });

  it("leaves the files of a closer typed folder alone, in either order", async () => {
    for (const order of [
      ["TV Shows/Weeds/Specials", "TV Shows/Weeds"],
      ["TV Shows/Weeds", "TV Shows/Weeds/Specials"],
    ]) {
      const { db, clipTypes } = await setup();
      for (const path of order) {
        await clipTypes.setFolderType(
          folder(path),
          path.endsWith("Specials") ? "filler" : "promo",
        );
      }

      await expect(typed(db)).resolves.toEqual({
        "TV Shows/Weeds/Season 1/s01e01.mkv": "promo",
        "TV Shows/Weeds/Season 1/s01e02.mkv": "promo",
        "TV Shows/Weeds/trailer.mkv": "promo",
        [SPECIAL]: "filler",
      });
    }
  });

  it("replaces the folder's earlier type, back to show too", async () => {
    const { db, clipTypes } = await setup();
    await clipTypes.setFolderType(folder("Ads"), "commercial");
    await clipTypes.setFolderType(folder("Ads"), "bumper");
    await expect(typed(db)).resolves.toEqual({ "Ads/cola.mp4": "bumper" });

    await expect(
      clipTypes.setFolderType(folder("Ads"), "show"),
    ).resolves.toEqual({ kind: "saved", changedItemCount: 1 });

    await expect(typed(db)).resolves.toEqual({});
    await expect(
      db.selectFrom("media_folder_types").selectAll().execute(),
    ).resolves.toEqual([
      {
        media_root_id: rootFixture.id,
        path: `${ROOT}/Ads`,
        path_key: `${ROOT}/Ads`,
        clip_type: "show",
      },
    ]);
  });

  it("types a media root that holds no file yet, but no other empty folder", async () => {
    const { db, clipTypes } = await setup([]);

    await expect(
      clipTypes.setFolderType(folder("Ads"), "commercial"),
    ).resolves.toEqual({ kind: "folder_not_found" });
    await expect(
      clipTypes.setFolderType(folder(""), "commercial"),
    ).resolves.toEqual({ kind: "saved", changedItemCount: 0 });

    await expect(
      db.selectFrom("media_folder_types").select("path").execute(),
    ).resolves.toEqual([{ path: ROOT }]);
    await expect(clipTypes.listRootTypes()).resolves.toEqual(
      new Map([
        [rootFixture.id, "commercial"],
        [animeRootFixture.id, "show"],
      ]),
    );
  });

  it("keeps a removed file right without counting it, and needs a cataloged one", async () => {
    const { db, clipTypes } = await setup();
    await db
      .updateTable("media_items")
      .set({ removed_at: 1 })
      .where("id", "in", ["Ads/cola.mp4", SPECIAL])
      .execute();

    await expect(
      clipTypes.setFolderType(folder("Ads"), "commercial"),
    ).resolves.toEqual({ kind: "folder_not_found" });
    await expect(
      clipTypes.setFolderType(folder("TV Shows/Weeds"), "promo"),
    ).resolves.toEqual({ kind: "saved", changedItemCount: 3 });

    await expect(typed(db)).resolves.toMatchObject({ [SPECIAL]: "promo" });
  });

  it.each([
    ["three-level", THREE_LEVEL_LIBRARY, rootFixture, "posix"],
    ["Windows", WINDOWS_LIBRARY, windowsRootFixture, "win32"],
  ] as const)(
    "selects for every folder of the %s library the files the resolver places in it",
    async (_label, library, root, platform) => {
      const { db, clipTypes } = await setup([...library], root, platform);
      const items = new MediaItemRepository(db, platform);
      const open = [root.path];
      let checked = 0;

      for (let path = open.pop(); path !== undefined; path = open.pop()) {
        const ref = { mediaRootId: root.id, path };
        const listed = await items.list({
          search: "",
          limit: 50,
          offset: 0,
          filter: { folder: ref },
        });
        const placed = library.filter(
          (item) =>
            resolveClipType(
              { path: item.path, ownType: null },
              [{ path, clipType: "promo" }],
              platform,
            ) === "promo",
        );
        expect(listed.items.map(({ id }) => id).sort()).toEqual(
          placed.map(({ id }) => id).sort(),
        );

        await clipTypes.setFolderType(ref, "promo");
        expect(Object.keys(await typed(db)).sort()).toEqual(
          placed.map(({ id }) => id).sort(),
        );
        await db.deleteFrom("media_folder_types").execute();
        await db
          .updateTable("media_items")
          .set({ effective_clip_type: "show" })
          .execute();

        const level = await items.listFolder(ref, 50, 0);
        if (level.kind !== "listed") throw new Error(`${path} was not listed`);
        open.push(...level.page.folders.map((below) => below.path));
        checked += 1;
      }
      expect(checked).toBe(platform === "posix" ? 8 : 4);
    },
  );

  it("knows a Windows folder by any casing of its name", async () => {
    const { db, clipTypes } = await setup(
      WINDOWS_LIBRARY,
      windowsRootFixture,
      "win32",
    );
    for (const [path, clipType] of [
      ["D:\\Média 📺\\TV Shows", "filler"],
      ["d:/MÉDIA 📺/tv SHOWS", "commercial"],
    ] as const) {
      await expect(
        clipTypes.setFolderType(
          { mediaRootId: windowsRootFixture.id, path },
          clipType,
        ),
      ).resolves.toEqual({ kind: "saved", changedItemCount: 2 });
    }

    expect(Object.values(await typed(db))).toEqual([
      "commercial",
      "commercial",
    ]);
    await expect(
      db.selectFrom("media_folder_types").select("clip_type").execute(),
    ).resolves.toEqual([{ clip_type: "commercial" }]);
  });
});

describe("ClipTypeRepository.setOwnTypes", () => {
  it("wins over every folder until Same as folder clears it", async () => {
    const { db, clipTypes } = await setup();
    await clipTypes.setFolderType(folder("TV Shows"), "promo");
    await clipTypes.setFolderType(folder("TV Shows/Weeds/Specials"), "filler");

    await expect(clipTypes.setOwnTypes([SPECIAL], "show")).resolves.toEqual({
      kind: "saved",
      changedItemCount: 1,
    });
    await clipTypes.setFolderType(folder("TV Shows/Weeds/Specials"), "bumper");
    expect(await typed(db)).not.toHaveProperty([SPECIAL]);

    await clipTypes.setOwnTypes([SPECIAL], null);
    expect(await typed(db)).toHaveProperty([SPECIAL], "bumper");
  });

  it("keeps a type equal to the folder's when the folder's changes", async () => {
    const { db, clipTypes } = await setup();
    await clipTypes.setFolderType(folder("Ads"), "commercial");

    await expect(
      clipTypes.setOwnTypes(["Ads/cola.mp4"], "commercial"),
    ).resolves.toEqual({ kind: "saved", changedItemCount: 0 });
    await clipTypes.setFolderType(folder("Ads"), "bumper");

    await expect(typed(db)).resolves.toEqual({ "Ads/cola.mp4": "commercial" });
  });

  it("returns each file to its own root's folders", async () => {
    const { db, clipTypes } = await setup([
      itemFixtureAt("movie", `${ROOT}/a.mkv`),
      itemFixtureAt("anime", `${animeRootFixture.path}/a.mkv`, {
        media_root_id: animeRootFixture.id,
      }),
    ]);
    await clipTypes.setFolderType(folder(""), "promo");
    await clipTypes.setOwnTypes(["movie", "anime"], "bumper");

    await clipTypes.setOwnTypes(["movie", "anime"], null);

    await expect(typed(db)).resolves.toEqual({ movie: "promo" });
  });

  it("tells apart the same folder cataloged under two nested roots", async () => {
    const { db, clipTypes } = await setup([]);
    const nested = { ...animeRootFixture, id: "nested", path: `${ROOT}/Ads` };
    await db
      .insertInto("media_roots")
      .values({ ...nested, path_key: nested.path })
      .execute();
    const path = `${nested.path}/cola.mp4`;
    await db
      .insertInto("media_items")
      .values([
        itemFixtureAt("outer", path),
        itemFixtureAt("inner", path, { media_root_id: nested.id }),
      ])
      .execute();
    await clipTypes.setFolderType(folder(""), "promo");
    await clipTypes.setFolderType(
      { mediaRootId: nested.id, path: nested.path },
      "commercial",
    );
    await clipTypes.setOwnTypes(["outer", "inner"], "bumper");

    await clipTypes.setOwnTypes(["outer", "inner"], null);

    await expect(typed(db)).resolves.toEqual({
      outer: "promo",
      inner: "commercial",
    });
  });

  it("writes nothing when any file is unknown or removed", async () => {
    const { db, clipTypes } = await setup();
    await db
      .updateTable("media_items")
      .set({ removed_at: 1 })
      .where("id", "=", SPECIAL)
      .execute();

    await expect(
      clipTypes.setOwnTypes(["zoo.mkv", "nope", SPECIAL], "promo"),
    ).resolves.toEqual({
      kind: "media_items_not_found",
      mediaItemIds: ["nope", SPECIAL],
    });

    await expect(typed(db)).resolves.toEqual({});
  });
});

describe("a folder of thousands of files", () => {
  const IDS = Array.from(
    { length: 1_200 },
    (_, index) => `ad-${String(index).padStart(4, "0")}`,
  );

  it.each([
    [
      "a folder's",
      (clipTypes: ReturnType<typeof clipTypeWriter>) =>
        clipTypes.setFolderType(folder(""), "promo"),
    ],
    [
      "their own",
      (clipTypes: ReturnType<typeof clipTypeWriter>) =>
        clipTypes.setOwnTypes(IDS, "promo"),
    ],
  ])(
    "lets the server do other work between the chunks of %s type's write",
    async (_label, write) => {
      const { db } = await setup([]);
      await insertTitledItems(db, IDS);
      let updates = 0;
      let updatesWhenEventLoopRan: number | undefined;
      const counter = countQueries(db, (node) => {
        if (node.kind !== "UpdateQueryNode") return;
        updates += 1;
        if (updates === 1) {
          setImmediate(() => {
            updatesWhenEventLoopRan = updates;
          });
        }
      });

      await expect(write(clipTypeWriter(counter.db))).resolves.toEqual({
        kind: "saved",
        changedItemCount: IDS.length,
      });

      expect(updates).toBe(3);
      expect(updatesWhenEventLoopRan).toBe(1);
    },
  );

  it("keeps the folder and every file as they were when the write dies partway", async () => {
    const { db, clipTypes } = await setup([]);
    await insertTitledItems(db, IDS);
    await sql`
      create trigger fail_last_file
      before update on media_items
      when new.id = ${sql.lit(IDS.at(-1))}
      begin
        select raise(abort, 'simulated crash');
      end
    `.execute(db);

    await expect(clipTypes.setFolderType(folder(""), "promo")).rejects.toThrow(
      /simulated crash/,
    );

    await expect(typed(db)).resolves.toEqual({});
    await expect(
      db.selectFrom("media_folder_types").selectAll().execute(),
    ).resolves.toEqual([]);
  });
});
