import type { FastifyInstance } from "fastify";
import type { Insertable } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { removeFromCatalog } from "../../catalog-removal/writes/remove-from-catalog.js";
import type { MediaItemTable } from "../../database/schema/media-item-table.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import { send, typeFiles } from "../../testing/api-requests.js";
import {
  animeRootFixture,
  itemFixtureAt,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  answerSuggestions,
  listSuggestions,
  namedGroup,
} from "../../testing/clip-type-suggestions.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const ROOT = rootFixture.path;
const MINUTE = 60_000;

/** A file of the fixture root whose ID is its path below the root. */
function file(
  path: string,
  overrides: Partial<Insertable<MediaItemTable>> = {},
) {
  return itemFixtureAt(path, `${ROOT}/${path}`, {
    duration_ms: 30 * MINUTE,
    ...overrides,
  });
}

/** Boots a server over the fixture root and the files given by path or row. */
async function startServer(...files: (string | Insertable<MediaItemTable>)[]) {
  return startTestServer({
    seed: async (db) => {
      await db
        .insertInto("media_roots")
        .values([rootFixture, animeRootFixture])
        .execute();
      const rows = files.map((entry) =>
        typeof entry === "string" ? file(entry) : entry,
      );
      for (const chunk of parameterChunks(rows)) {
        await db.insertInto("media_items").values(chunk).execute();
      }
    },
  });
}

/** The IDs of every suggested file, in listed order. */
async function suggested(server: FastifyInstance, query?: string) {
  const { groups } = await listSuggestions(server, query);
  return groups.flatMap((group) => group.files.map((row) => row.mediaItemId));
}

/** Each file's effective and own type, for those that have either. */
async function types({
  db,
}: Pick<Awaited<ReturnType<typeof startServer>>, "db">) {
  const rows = await db
    .selectFrom("media_items")
    .select(["id", "effective_clip_type", "clip_type"])
    .execute();
  return Object.fromEntries(
    rows
      .filter((row) => row.effective_clip_type !== "show" || row.clip_type)
      .map((row) => [row.id, [row.effective_clip_type, row.clip_type]]),
  );
}

/** Every typed folder's path below the root, with its type. */
async function folderTypes({
  db,
}: Pick<Awaited<ReturnType<typeof startServer>>, "db">) {
  const rows = await db
    .selectFrom("media_folder_types")
    .select(["path", "clip_type"])
    .execute();
  return Object.fromEntries(
    rows.map((row) => [row.path.slice(ROOT.length + 1), row.clip_type]),
  );
}

/** Types a folder of the fixture root through the route. */
async function typeFolder(
  server: FastifyInstance,
  folder: string,
  clipType: string,
) {
  const { status } = await send(
    server,
    "PUT",
    "/media-items/folder/clip-type",
    { mediaRootId: rootFixture.id, path: `${ROOT}/${folder}`, clipType },
  );
  expect(status).toBe(200);
}

describe("GET /media-items/clip-type-suggestions", () => {
  it("groups files by evidence and folder, shortest first, and types none", async () => {
    const context = await startServer(
      file("Commercials/long.mkv", { duration_ms: 2 * MINUTE }),
      file("Commercials/80s/short.mkv", { duration_ms: MINUTE / 2 }),
      file("Commercials/unread.mkv", {
        duration_ms: null,
        has_audio: null,
        has_video: null,
        status: "probe_failed",
        probe_error: "no answer",
      }),
      file("Mixed/ad.mkv", { duration_ms: MINUTE }),
      "Weeds/Season 1/s01e01.mkv",
      "Weeds/Season 0/christmas.mkv",
      file("Weeds/Featurettes/making-of.mkv", { duration_ms: 5 * MINUTE }),
      "Movies/Alien (1979).mkv",
    );

    const page = await listSuggestions(context.server);

    const row = (id: string, durationMs: number | null) => ({
      mediaItemId: id,
      title: "Example",
      path: `${ROOT}/${id}`,
      durationMs,
    });
    expect(page).toEqual({
      fingerprint: expect.any(String) as string,
      total: 6,
      groups: [
        {
          ...namedGroup(`${ROOT}/Commercials`),
          clipType: "commercial",
          fileCount: 3,
          files: [
            row("Commercials/80s/short.mkv", MINUTE / 2),
            row("Commercials/long.mkv", 2 * MINUTE),
            row("Commercials/unread.mkv", null),
          ],
        },
        {
          ...namedGroup(`${ROOT}/Mixed`, { evidence: "short" }),
          clipType: "commercial",
          fileCount: 1,
          files: [row("Mixed/ad.mkv", MINUTE)],
        },
        {
          ...namedGroup(`${ROOT}/Weeds/Featurettes`, { evidence: "extra" }),
          clipType: "filler",
          fileCount: 1,
          files: [row("Weeds/Featurettes/making-of.mkv", 5 * MINUTE)],
        },
        {
          ...namedGroup(`${ROOT}/Weeds/Season 0`, {
            evidence: "season_zero",
            startsTicked: false,
          }),
          clipType: "filler",
          fileCount: 1,
          files: [row("Weeds/Season 0/christmas.mkv", 30 * MINUTE)],
        },
      ],
    });
    await expect(types(context)).resolves.toEqual({});
  });

  it("pages through a group's files without a gap, saying how many it has", async () => {
    const ads = Array.from({ length: 5 }, (_, index) =>
      file(`Ads/${index}.mkv`, { duration_ms: (index + 1) * 1_000 }),
    );
    const { server } = await startServer(...ads, "Bumpers/a.mkv");

    const pages = await Promise.all(
      [0, 2, 4, 6].map((offset) =>
        listSuggestions(server, `limit=2&offset=${offset}`),
      ),
    );

    expect(
      pages.map(({ total, groups }) => [
        total,
        ...groups.map((group) => [group.fileCount, group.files.length]),
      ]),
    ).toEqual([[6, [5, 2]], [6, [5, 2]], [6, [5, 1], [1, 1]], [6]]);
    expect(
      pages.flatMap(({ groups }) =>
        groups.flatMap((group) => group.files.map((row) => row.mediaItemId)),
      ),
    ).toEqual([...ads.map((ad) => ad.id), "Bumpers/a.mkv"]);
  });

  it("asks about shows without a type of their own only", async () => {
    const { server, db } = await startServer(
      file("Clips/typed.mkv", { duration_ms: MINUTE }),
      file("Filler/in-typed-folder.mkv", { duration_ms: MINUTE }),
      file("Mixed/gone.mkv", { duration_ms: MINUTE }),
      file("Mixed/asked.mkv", { duration_ms: MINUTE }),
    );
    await typeFiles(server, ["Clips/typed.mkv"], "show");
    await typeFolder(server, "Filler", "filler");
    await db
      .updateTable("media_items")
      .set({ removed_at: 1 })
      .where("id", "=", "Mixed/gone.mkv")
      .execute();

    await expect(suggested(server)).resolves.toEqual(["Mixed/asked.mkv"]);
  });

  it("asks about a file loose in a show's own folder, unticked", async () => {
    const { server } = await startServer(
      "Firefly/Gag Reel.mkv",
      "Firefly/Bonus Disc/Tour.mkv",
      file("Firefly/short.mkv", { duration_ms: MINUTE }),
      "Firefly/Season 1/s01e01.mkv",
      // Folders whose episodes name a series of their own, or that hold none.
      "Downloads Here/Heat.mkv",
      "Downloads Here/Weeds.S01E01.mkv",
      "Heat (1995)/Heat.mkv",
      "Loose.mkv",
    );

    const { groups } = await listSuggestions(server);

    expect(
      groups.map(({ evidence, clipType, startsTicked, files }) => [
        files.map((row) => row.mediaItemId),
        evidence,
        clipType,
        startsTicked,
      ]),
    ).toEqual([
      [["Firefly/short.mkv"], "short", "commercial", false],
      [["Firefly/Gag Reel.mkv"], "no_episode_number", "filler", false],
      [["Firefly/Bonus Disc/Tour.mkv"], "no_episode_number", "filler", false],
    ]);
  });

  it("reads a match, a skipped track, and a corrected episode as evidence", async () => {
    const short = { duration_ms: MINUTE };
    const { server, db } = await startServer(
      file("Mixed/matched.mkv", short),
      file("Mixed/corrected.mkv", short),
      file("Mixed/ad.mkv", short),
      "Weeds/t_01.mkv",
    );
    const decision = {
      lookup_error: null,
      lookup_error_kind: null,
      looked_up_at: null,
      evidence: "{}",
      matched_duration_ms: null,
    };
    await db
      .insertInto("metadata_matches")
      .values([
        {
          ...decision,
          media_item_id: "Mixed/matched.mkv",
          state: "matched",
          extra: 0,
          matched_duration_ms: MINUTE,
        },
        {
          ...decision,
          media_item_id: "Weeds/t_01.mkv",
          state: "unmatched",
          extra: 1,
        },
      ])
      .execute();
    const corrected = await send(
      server,
      "PATCH",
      "/metadata/corrections/Mixed%2Fcorrected.mkv",
      { episodeNumber: 3 },
    );
    expect(corrected.status).toBe(200);

    const { groups } = await listSuggestions(server);

    expect(
      groups.map(({ evidence, files }) => [evidence, files[0]?.mediaItemId]),
    ).toEqual([
      ["short", "Mixed/ad.mkv"],
      ["extra", "Weeds/t_01.mkv"],
    ]);
  });
});

describe("POST /media-items/clip-type-suggestions/accept", () => {
  it("types the evidence folder for a whole group, not its subfolders", async () => {
    const context = await startServer(
      "Commercials/80s/cola.mkv",
      "Commercials/90s/soda.mkv",
      "Movies/Alien.mkv",
    );

    await expect(
      answerSuggestions(
        context.server,
        "accept",
        namedGroup(`${ROOT}/Commercials`),
      ),
    ).resolves.toEqual({ status: 200, body: { acceptedItemCount: 2 } });

    await expect(folderTypes(context)).resolves.toEqual({
      Commercials: "commercial",
    });
    await expect(types(context)).resolves.toEqual({
      "Commercials/80s/cola.mkv": ["commercial", null],
      "Commercials/90s/soda.mkv": ["commercial", null],
    });
    await expect(suggested(context.server)).resolves.toEqual([]);
  });

  it.each([
    ["listing one", { mediaItemIds: ["Ads/a.mkv"] }],
    ["leaving the others out", { exceptMediaItemIds: ["Ads/b.mkv"] }],
  ])("types only the files of part of a group, %s", async (_label, part) => {
    const context = await startServer("Ads/a.mkv", "Ads/b.mkv");

    await expect(
      answerSuggestions(
        context.server,
        "accept",
        namedGroup(`${ROOT}/Ads`, part),
      ),
    ).resolves.toMatchObject({ body: { acceptedItemCount: 1 } });

    await expect(folderTypes(context)).resolves.toEqual({});
    await expect(types(context)).resolves.toEqual({
      "Ads/a.mkv": ["commercial", "commercial"],
    });
    await expect(suggested(context.server)).resolves.toEqual(["Ads/b.mkv"]);
  });

  it("types a group longer than any page", async () => {
    const context = await startServer(
      ...Array.from({ length: 450 }, (_, index) => `Ads/${index}.mkv`),
      ...Array.from({ length: 450 }, (_, index) => `Weeds/Extras/${index}.mkv`),
    );

    await expect(
      answerSuggestions(
        context.server,
        "accept",
        namedGroup(`${ROOT}/Ads`),
        namedGroup(`${ROOT}/Weeds/Extras`, { evidence: "extra" }),
      ),
    ).resolves.toMatchObject({ body: { acceptedItemCount: 900 } });

    // An extra's folder is no evidence of what else it will hold.
    await expect(folderTypes(context)).resolves.toEqual({ Ads: "commercial" });
    expect(Object.keys(await types(context))).toHaveLength(900);
    await expect(suggested(context.server)).resolves.toEqual([]);
  });

  it("leaves a declined file a show and its folder untyped", async () => {
    const context = await startServer("Ads/a.mkv", "Ads/b.mkv", "Ads/c.mkv");
    const { server } = context;
    await expect(
      answerSuggestions(
        server,
        "decline",
        namedGroup(`${ROOT}/Ads`, { mediaItemIds: ["Ads/a.mkv"] }),
      ),
    ).resolves.toEqual({ status: 200, body: { declinedItemCount: 1 } });

    await answerSuggestions(server, "accept", namedGroup(`${ROOT}/Ads`));

    await expect(folderTypes(context)).resolves.toEqual({});
    await expect(types(context)).resolves.toEqual({
      "Ads/b.mkv": ["commercial", "commercial"],
      "Ads/c.mkv": ["commercial", "commercial"],
    });
    await expect(suggested(server)).resolves.toEqual([]);
  });

  it("types no file still waiting in a group below, until both are accepted", async () => {
    const files = ["Ads/a.mkv", "Ads/Bumpers/b.mkv"];
    const apart = await startServer(...files);
    await answerSuggestions(apart.server, "accept", namedGroup(`${ROOT}/Ads`));
    await expect(folderTypes(apart)).resolves.toEqual({});
    await expect(types(apart)).resolves.toEqual({
      "Ads/a.mkv": ["commercial", "commercial"],
    });

    const together = await startServer(...files);
    await answerSuggestions(
      together.server,
      "accept",
      namedGroup(`${ROOT}/Ads`),
      namedGroup(`${ROOT}/Ads/Bumpers`),
    );
    await expect(folderTypes(together)).resolves.toEqual({
      Ads: "commercial",
      "Ads/Bumpers": "bumper",
    });
    await expect(types(together)).resolves.toEqual({
      "Ads/a.mkv": ["commercial", null],
      "Ads/Bumpers/b.mkv": ["bumper", null],
    });
  });

  it("types the files of a folder inside that the owner called shows", async () => {
    const context = await startServer("Ads/a.mkv", "Ads/Films/b.mkv");
    await typeFolder(context.server, "Ads/Films", "show");

    await answerSuggestions(
      context.server,
      "accept",
      namedGroup(`${ROOT}/Ads`),
    );

    await expect(folderTypes(context)).resolves.toEqual({
      Ads: "commercial",
      "Ads/Films": "show",
    });
    await expect(types(context)).resolves.toEqual({
      "Ads/a.mkv": ["commercial", null],
      "Ads/Films/b.mkv": ["commercial", "commercial"],
    });
  });

  it.each([
    ["the evidence folder itself", "Ads", "Ads/Films", "filler"],
    ["the evidence folder itself, as shows", "Ads", "Ads/Films", "show"],
    ["a folder above it", "Stuff", "Stuff/Ads/Films", "filler"],
  ])(
    "keeps the type the owner gave %s, typing the files alone",
    async (_label, typed, films, clipType) => {
      const path = `${films}/heat.mkv`;
      const context = await startServer(path);
      await typeFolder(context.server, typed, clipType);
      await typeFolder(context.server, films, "show");

      await expect(
        answerSuggestions(
          context.server,
          "accept",
          namedGroup(`${ROOT}/${films.replace("/Films", "")}`),
        ),
      ).resolves.toMatchObject({ body: { acceptedItemCount: 1 } });

      await expect(folderTypes(context)).resolves.toEqual({
        [typed]: clipType,
        [films]: "show",
      });
      await expect(types(context)).resolves.toEqual({
        [path]: ["commercial", "commercial"],
      });
    },
  );

  it("types the files directly in a folder the owner called shows", async () => {
    const context = await startServer("Ads/a.mkv");
    await typeFolder(context.server, "Ads", "show");

    await answerSuggestions(
      context.server,
      "accept",
      namedGroup(`${ROOT}/Ads`),
    );

    await expect(folderTypes(context)).resolves.toEqual({ Ads: "show" });
    await expect(types(context)).resolves.toEqual({
      "Ads/a.mkv": ["commercial", "commercial"],
    });
  });

  it("keeps the type the owner gave a file, now and as its folder's", async () => {
    const context = await startServer("Ads/a.mkv", "Ads/typed.mkv");
    await typeFiles(context.server, ["Ads/typed.mkv"], "bumper");

    await answerSuggestions(
      context.server,
      "accept",
      namedGroup(`${ROOT}/Ads`),
    );

    await expect(types(context)).resolves.toEqual({
      "Ads/a.mkv": ["commercial", null],
      "Ads/typed.mkv": ["bumper", "bumper"],
    });
  });

  // The list the owner answered had the film; another window settled it since.
  it.each([
    ["leaving it out", { exceptMediaItemIds: ["Ads/film.mkv"] }],
    ["listing the other", { mediaItemIds: ["Ads/a.mkv"] }],
  ])(
    "types no folder when a file left out has since left the list, %s",
    async (_label, part) => {
      const context = await startServer("Ads/a.mkv", "Ads/film.mkv");
      await typeFiles(context.server, ["Ads/film.mkv"], "show");

      await answerSuggestions(
        context.server,
        "accept",
        namedGroup(`${ROOT}/Ads`, part),
      );

      await expect(folderTypes(context)).resolves.toEqual({});
      await expect(types(context)).resolves.toEqual({
        "Ads/a.mkv": ["commercial", "commercial"],
        "Ads/film.mkv": ["show", "show"],
      });
    },
  );

  it("never retypes a clip outside the group when the folder's type would", async () => {
    const context = await startServer(
      "Stuff/Ads/New/a.mkv",
      "Stuff/Ads/filler.mkv",
    );
    await typeFolder(context.server, "Stuff", "filler");
    await typeFolder(context.server, "Stuff/Ads/New", "show");

    await answerSuggestions(
      context.server,
      "accept",
      namedGroup(`${ROOT}/Stuff/Ads`),
    );

    await expect(types(context)).resolves.toEqual({
      "Stuff/Ads/New/a.mkv": ["commercial", "commercial"],
      "Stuff/Ads/filler.mkv": ["filler", null],
    });
  });

  it("keeps a removed file's type right in a folder it types", async () => {
    const context = await startServer("Ads/a.mkv", "Ads/removed.mkv");
    // Once ready, since starting purges removed files.
    await context.server.ready();
    await context.db
      .updateTable("media_items")
      .set({ removed_at: 1 })
      .where("id", "=", "Ads/removed.mkv")
      .execute();

    await expect(
      answerSuggestions(context.server, "accept", namedGroup(`${ROOT}/Ads`)),
    ).resolves.toMatchObject({ body: { acceptedItemCount: 1 } });

    await expect(types(context)).resolves.toMatchObject({
      "Ads/removed.mkv": ["commercial", null],
    });
  });

  it.each([
    ["a file joined", ["Ads/new.mkv"], undefined],
    ["a file left", [], "Ads/b.mkv"],
    ["one file took another's place", ["Ads/new.mkv"], "Ads/b.mkv"],
  ])(
    "settles only listed files, either way, once %s since the list was read",
    async (_label, added, typed) => {
      const context = await startServer("Ads/a.mkv", "Ads/b.mkv", "Ads/c.mkv");
      const { server, db } = context;
      const { fingerprint } = await listSuggestions(server);
      for (const path of added) {
        await db.insertInto("media_items").values(file(path)).execute();
      }
      if (typed) await typeFiles(server, [typed], "show");
      const answer = (kind: string, part = {}) =>
        send(server, "POST", `/media-items/clip-type-suggestions/${kind}`, {
          fingerprint,
          selections: [namedGroup(`${ROOT}/Ads`, part)],
        });
      const before = await suggested(server);

      for (const part of [{}, { exceptMediaItemIds: ["Ads/a.mkv"] }]) {
        await expect(answer("accept", part)).resolves.toEqual({
          status: 200,
          body: { acceptedItemCount: 0 },
        });
        await expect(answer("decline", part)).resolves.toEqual({
          status: 200,
          body: { declinedItemCount: 0 },
        });
      }
      await expect(suggested(server)).resolves.toEqual(before);
      await expect(folderTypes(context)).resolves.toEqual({});

      await expect(
        answer("accept", { mediaItemIds: ["Ads/a.mkv"] }),
      ).resolves.toMatchObject({ body: { acceptedItemCount: 1 } });
      await expect(
        answer("decline", { mediaItemIds: ["Ads/c.mkv"] }),
      ).resolves.toMatchObject({ body: { declinedItemCount: 1 } });
    },
  );

  it("refuses an answer that does not say which list it is for", async () => {
    const { server } = await startServer("Ads/a.mkv");
    for (const kind of ["accept", "decline"]) {
      await expect(
        send(server, "POST", `/media-items/clip-type-suggestions/${kind}`, {
          selections: [namedGroup(`${ROOT}/Ads`)],
        }),
      ).resolves.toMatchObject({ status: 400 });
    }
    await expect(suggested(server)).resolves.toEqual(["Ads/a.mkv"]);
  });

  it("passes over what is no longer suggested, or not for that reason", async () => {
    const context = await startServer("Ads/a.mkv", "Ads/b.mkv");
    await typeFiles(context.server, ["Ads/b.mkv"], "promo");

    await expect(
      answerSuggestions(
        context.server,
        "accept",
        namedGroup(`${ROOT}/Ads`, { mediaItemIds: ["Ads/b.mkv", "nope"] }),
        namedGroup(`${ROOT}/Ads`, { evidence: "short" }),
        namedGroup(`${ROOT}/Gone`),
        namedGroup("not a path"),
        namedGroup(`${ROOT}/Ads`, { mediaRootId: animeRootFixture.id }),
      ),
    ).resolves.toEqual({ status: 200, body: { acceptedItemCount: 0 } });

    await expect(types(context)).resolves.toEqual({
      "Ads/b.mkv": ["promo", "promo"],
    });
  });

  it.each([
    ["no selection", []],
    ["unknown evidence", [{ ...namedGroup(ROOT), evidence: "hunch" }]],
    [
      "both files and exceptions",
      [{ ...namedGroup(ROOT), mediaItemIds: [], exceptMediaItemIds: [] }],
    ],
  ])("refuses %s, as declining does", async (_label, selections) => {
    const { server } = await startServer("Ads/a.mkv");

    for (const answer of ["accept", "decline"] as const) {
      await expect(
        answerSuggestions(server, answer, ...selections),
      ).resolves.toMatchObject({
        status: 400,
        body: { error: { code: "invalid_request" } },
      });
    }
  });
});

describe("POST /media-items/clip-type-suggestions/decline", () => {
  it("settles a whole group but its exceptions, changing no type", async () => {
    const context = await startServer(
      "Weeds/Extras/a.mkv",
      "Weeds/Extras/b.mkv",
    );
    const group = namedGroup(`${ROOT}/Weeds/Extras`, { evidence: "extra" });

    await expect(
      answerSuggestions(context.server, "decline", {
        ...group,
        exceptMediaItemIds: ["Weeds/Extras/b.mkv"],
      }),
    ).resolves.toEqual({ status: 200, body: { declinedItemCount: 1 } });

    await expect(suggested(context.server)).resolves.toEqual([
      "Weeds/Extras/b.mkv",
    ]);
    await expect(types(context)).resolves.toEqual({});
  });

  it("holds while the file is typed another way and back", async () => {
    const { server } = await startServer("Weeds/Extras/a.mkv");
    const group = namedGroup(`${ROOT}/Weeds/Extras`, { evidence: "extra" });
    await answerSuggestions(server, "decline", group);

    await typeFolder(server, "Weeds", "promo");
    await typeFolder(server, "Weeds", "show");

    await expect(suggested(server)).resolves.toEqual([]);
  });

  it("ends when the owner deletes the file from the catalog", async () => {
    const { server, db } = await startServer("Weeds/Extras/a.mkv");
    await answerSuggestions(
      server,
      "decline",
      namedGroup(`${ROOT}/Weeds/Extras`, { evidence: "extra" }),
    );

    // The row itself can outlast this, until nothing on the air needs it.
    await removeFromCatalog(db, { mediaItemIds: ["Weeds/Extras/a.mkv"] }, 1);

    await expect(
      db.selectFrom("clip_type_suggestion_decisions").selectAll().execute(),
    ).resolves.toEqual([]);
  });
});
