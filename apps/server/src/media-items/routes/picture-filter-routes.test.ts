import type { FastifyInstance } from "fastify";
import type { Insertable } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { MediaItemTable } from "../../database/schema/media-item-table.js";
import { send } from "../../testing/api-requests.js";
import {
  FIXTURE_TIME,
  rootFixture,
  titledItemFixture,
} from "../../testing/catalog-fixtures.js";
import { PROBE_RESULT } from "../../testing/discovery-fixtures.js";
import {
  correctionRow,
  EPISODE_FACTS,
} from "../../testing/metadata-match-fixtures.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../testing/test-environment.js";
import { toSourceFactColumns } from "../persistence/source-fact-columns.js";

afterEach(cleanUpTestEnvironment);

const { video, audio } = PROBE_RESULT;

// An item scanned with the fixture's video facts, changed as a test needs.
function scanned(
  id: string,
  facts: Partial<NonNullable<typeof video>>,
): Insertable<MediaItemTable> {
  return titledItemFixture(
    id,
    toSourceFactColumns({ video: video && { ...video, ...facts }, audio }),
  );
}

// Items whose picture is unknown: one with sound only, one never scanned.
const UNKNOWN = [
  titledItemFixture("sound-only", toSourceFactColumns({ video: null, audio })),
  titledItemFixture("unscanned"),
];

// Release dates TMDB gave and the owner corrected, by item ID.
interface ReleaseDates {
  facts?: Record<string, string | null>;
  corrections?: Record<string, string>;
}

// Boots the real composition over a catalog holding `items`.
async function startWith(
  items: Insertable<MediaItemTable>[],
  { facts = {}, corrections = {} }: ReleaseDates = {},
): Promise<FastifyInstance> {
  const { server } = await startTestServer({
    seed: async (db) => {
      await db.insertInto("media_roots").values(rootFixture).execute();
      await db.insertInto("media_items").values(items).execute();
      for (const [id, release_date] of Object.entries(facts)) {
        await db
          .insertInto("content_facts")
          .values({ ...EPISODE_FACTS, media_item_id: id, release_date })
          .execute();
      }
      for (const [id, release_date] of Object.entries(corrections)) {
        await db
          .insertInto("metadata_corrections")
          .values(correctionRow(id, { release_date }))
          .execute();
      }
    },
  });
  return server;
}

// The IDs a filter query keeps, in catalog order, which is by ID here.
async function kept(server: FastifyInstance, query: string) {
  const { status, body } = await send(server, "GET", `/media-items?${query}`);
  expect(status).toBe(200);
  return (body as { items: { id: string }[] }).items.map(({ id }) => id);
}

describe("picture filters", () => {
  it.each([
    ["sd", ["h0480", "h0719"]],
    ["720p", ["h0720", "h1079"]],
    ["1080p", ["h1080", "h2159"]],
    ["4k", ["h2160", "h4320"]],
  ])("keeps the frame heights %s names", async (size, ids) => {
    const heights = [480, 719, 720, 1079, 1080, 2159, 2160, 4320];
    const server = await startWith([
      ...heights.map((height) =>
        scanned(`h${String(height).padStart(4, "0")}`, { height }),
      ),
      ...UNKNOWN,
    ]);

    await expect(kept(server, `pictureSize=${size}`)).resolves.toEqual(ids);
  });

  it.each([
    ["16:9", 1920, 1080, { num: 1, den: 1 }, "widescreen"],
    ["just above 1.6", 1282, 800, { num: 1, den: 1 }, "widescreen"],
    ["exactly 1.6", 1280, 800, { num: 1, den: 1 }, "widescreen"],
    ["just below 1.6", 1279, 800, { num: 1, den: 1 }, "4:3"],
    ["exactly 1.6 with no stated pixel shape", 768, 480, null, "widescreen"],
    ["just below 1.6 with no stated pixel shape", 767, 480, null, "4:3"],
    ["a 1.767 encode", 848, 480, { num: 1, den: 1 }, "widescreen"],
    ["a 1.773 encode", 624, 352, { num: 1, den: 1 }, "widescreen"],
    ["a slightly cropped 16:9", 1904, 1080, { num: 1, den: 1 }, "widescreen"],
    ["a 1.66:1 film", 1792, 1080, { num: 1, den: 1 }, "widescreen"],
    ["wider than 16:9", 1920, 800, { num: 1, den: 1 }, "widescreen"],
    ["anamorphic NTSC", 720, 480, { num: 32, den: 27 }, "widescreen"],
    ["anamorphic PAL", 720, 576, { num: 64, den: 45 }, "widescreen"],
    ["4:3", 640, 480, null, "4:3"],
    ["4:3 NTSC", 720, 480, { num: 8, den: 9 }, "4:3"],
    ["a wide frame of narrow pixels", 1920, 1080, { num: 3, den: 4 }, "4:3"],
  ])(
    "gives %s one shape",
    async (_, width, height, sampleAspectRatio, shape) => {
      const server = await startWith([
        scanned("item", { width, height, sampleAspectRatio }),
        ...UNKNOWN,
      ]);

      await expect(kept(server, "shape=widescreen")).resolves.toEqual(
        shape === "widescreen" ? ["item"] : [],
      );
      await expect(kept(server, "shape=4:3")).resolves.toEqual(
        shape === "4:3" ? ["item"] : [],
      );
    },
  );

  it("keeps a field order from the header or detection alike, never an unknown one", async () => {
    const server = await startWith([
      scanned("a", { fieldOrder: "interlaced", fieldOrderSource: "header" }),
      scanned("b", { fieldOrder: "interlaced", fieldOrderSource: "detected" }),
      scanned("c", { fieldOrder: "progressive", fieldOrderSource: "detected" }),
      scanned("d", { fieldOrder: null, fieldOrderSource: null }),
      ...UNKNOWN,
    ]);

    await expect(kept(server, "fieldOrder=interlaced")).resolves.toEqual([
      "a",
      "b",
    ]);
    await expect(kept(server, "fieldOrder=progressive")).resolves.toEqual([
      "c",
    ]);
    await expect(
      kept(server, "fieldOrder=interlaced&fieldOrder=progressive"),
    ).resolves.toEqual(["a", "b", "c"]);
  });

  it("finds only items no scan has recorded facts for as needing a rescan", async () => {
    const server = await startWith([scanned("item", {}), ...UNKNOWN]);

    await expect(kept(server, "detail=needs_rescan")).resolves.toEqual([
      "unscanned",
    ]);
  });
});

describe("decades", () => {
  const items = ["a", "b", "c", "d", "e"].map((id) => titledItemFixture(id));
  const dates = {
    // `d` has no date, and `e` no metadata at all.
    facts: { a: "1989-12-31", b: "1990", c: "1999-12", d: null },
    corrections: { a: "2003" },
  };

  it("reads the decade from the corrected year, else TMDB's date", async () => {
    const server = await startWith(items, dates);

    await expect(kept(server, "decade=1990")).resolves.toEqual(["b", "c"]);
    await expect(kept(server, "decade=2000")).resolves.toEqual(["a"]);
    await expect(kept(server, "decade=1980")).resolves.toEqual([]);
    await expect(kept(server, "decade=1990&decade=2000")).resolves.toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("lists only decades with a cataloged item, oldest first, with counts", async () => {
    const server = await startWith(
      [...items, titledItemFixture("removed", { removed_at: FIXTURE_TIME })],
      { ...dates, facts: { ...dates.facts, removed: "1975" } },
    );

    await expect(send(server, "GET", "/media-items/decades")).resolves.toEqual({
      status: 200,
      body: [
        { decade: 1990, itemCount: 2 },
        { decade: 2000, itemCount: 1 },
      ],
    });
  });

  it("lists none before anything has a release date", async () => {
    const server = await startWith(items);

    await expect(send(server, "GET", "/media-items/decades")).resolves.toEqual({
      status: 200,
      body: [],
    });
  });

  it("refuses a year that starts no decade", async () => {
    const server = await startWith(items);

    await expect(
      send(server, "GET", "/media-items?decade=1994"),
    ).resolves.toMatchObject({ status: 400 });
  });
});

it.each(["/media-items/search", "/media-items/matches"])(
  "combines every section in a body sent to %s",
  async (url) => {
    const wanted = {
      height: 480,
      width: 640,
      sampleAspectRatio: null,
      fieldOrder: "interlaced",
    } as const;
    const server = await startWith(
      [
        scanned("match", wanted),
        scanned("other-decade", wanted),
        scanned("other-order", { ...wanted, fieldOrder: "progressive" }),
        scanned("other-shape", { ...wanted, width: 854 }),
        scanned("other-size", { ...wanted, width: 960, height: 720 }),
      ],
      {
        facts: {
          match: "1994",
          "other-decade": "2004",
          "other-order": "1994",
          "other-shape": "1994",
          "other-size": "1994",
        },
      },
    );

    const { status, body } = await send(server, "POST", url, {
      filter: {
        pictureSize: ["sd"],
        shape: ["4:3"],
        fieldOrder: ["interlaced"],
        decade: [1990],
      },
    });

    expect(status).toBe(200);
    expect(body).toMatchObject({ items: [{ id: "match" }], total: 1 });
  },
);
