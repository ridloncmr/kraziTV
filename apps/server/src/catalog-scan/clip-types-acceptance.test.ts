import { join } from "node:path";

import type { ClipType } from "@krazitv/media";
import { afterEach, describe, expect, it } from "vitest";

import { removeFromCatalog } from "../catalog-removal/writes/remove-from-catalog.js";
import { ClipTypeRepository } from "../clip-types/clip-type-repository.js";
import { MediaItemRepository } from "../media-items/persistence/media-item-repository.js";
import { rootFixture } from "../testing/catalog-fixtures.js";
import {
  ALIEN_PATH as ALIEN,
  itemId,
  matchDecisions,
  retryToEnd,
  ROOT,
  scannedWithFailures,
  scanToEnd,
  setupEnrichmentScan,
  waitForScanEnd,
} from "../testing/enrichment-scan.js";
import { createBarrier } from "../testing/test-barrier.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

type Scan = Awaited<ReturnType<typeof setupEnrichmentScan>>;

// A commercial a lookup would search for as a movie, and one kept as an extra.
const COLA = "Commercials/Cola (1984)/cola.mkv";
const COLA_EXTRA = "Commercials/Featurettes/making-of.mkv";

/** Types a folder by its path below the root; an empty path is the root. */
async function typeFolder({ db }: Scan, folder: string, clipType: ClipType) {
  await expect(
    new ClipTypeRepository(db).setFolderType(
      { mediaRootId: rootFixture.id, path: join(ROOT, folder) },
      clipType,
    ),
  ).resolves.toMatchObject({ kind: "saved" });
}

/** Gives one file its own type, or its folder's again for null. */
async function typeFile(context: Scan, file: string, type: ClipType | null) {
  await new ClipTypeRepository(context.db).setOwnTypes(
    [await itemId(context, file)],
    type,
  );
}

/** Every file's stored effective type, by its path below the root. */
async function types({ db }: Scan) {
  const rows = await db
    .selectFrom("media_items")
    .select(["path", "effective_clip_type"])
    .execute();
  return Object.fromEntries(
    rows.map((row) => [
      row.path.slice(ROOT.length + 1).replaceAll("\\", "/"),
      row.effective_clip_type,
    ]),
  );
}

/** The fixture root's match counts, as the root list shows them. */
async function counts({ db }: Scan) {
  return (await new MediaItemRepository(db).countMatchesByRoot()).get(
    rootFixture.id,
  );
}

/** The titles TMDB was asked to search for. */
function searches({ tmdb }: Scan) {
  return tmdb.requests.flatMap((url) => url.searchParams.get("query") ?? []);
}

describe("clip types at scan", () => {
  it.each([undefined, "new_files"] as const)(
    "types new files by folder and looks up only the show (kind: %s)",
    async (kind) => {
      const files: string[] = ["Commercials/first.mkv"];
      const context = await setupEnrichmentScan({ files, key: true });
      await scanToEnd(context);
      await typeFolder(context, "Commercials", "commercial");
      context.tmdb.requests.length = 0;
      files.push(COLA, COLA_EXTRA, ALIEN);

      const status = await scanToEnd(context, kind);

      expect(status).toMatchObject({ phase: "completed", lookupCount: 1 });
      await expect(types(context)).resolves.toEqual({
        "Commercials/first.mkv": "commercial",
        [COLA]: "commercial",
        [COLA_EXTRA]: "commercial",
        [ALIEN]: "show",
      });
      expect(searches(context)).toEqual(["Alien"]);
      const decided = (await matchDecisions(context)).map(({ file }) => file);
      expect(decided).toContain(ALIEN);
      expect(decided).not.toContain(COLA);
      expect(decided).not.toContain(COLA_EXTRA);
      await expect(counts(context)).resolves.toMatchObject({
        notLookedUp: 0,
        failedLookups: 0,
      });
    },
  );

  it("makes no TMDB request for a root typed before its first scan", async () => {
    const context = await setupEnrichmentScan({ files: [COLA, ALIEN] });
    await typeFolder(context, "", "infomercial");

    await scanToEnd(context);

    expect(context.tmdb.requests).toEqual([]);
    await expect(types(context)).resolves.toEqual({
      [COLA]: "infomercial",
      [ALIEN]: "infomercial",
    });
  });

  it("gives new files the type their folder got while the scan looked them up", async () => {
    const files = ["Commercials/first.mkv"];
    const context = await setupEnrichmentScan({ files });
    await scanToEnd(context);
    files.push(COLA, ALIEN);
    const held = createBarrier();
    context.tmdb.holds.set("/3/search/movie", held);

    await context.scanner.start(rootFixture.id);
    await held.reached;
    await typeFolder(context, "Commercials", "commercial");
    held.release();
    await waitForScanEnd(context);

    await expect(types(context)).resolves.toMatchObject({
      [COLA]: "commercial",
      [ALIEN]: "show",
    });
    const decided = (await matchDecisions(context)).map(({ file }) => file);
    expect(decided).toContain(ALIEN);
    expect(decided).not.toContain(COLA);
  });

  it("leaves a file whose folder became shows during the scan waiting for a lookup", async () => {
    const files = ["Films/first.mkv", ALIEN];
    const context = await setupEnrichmentScan({ files });
    await scanToEnd(context);
    await typeFolder(context, "Films", "promo");
    files.push("Films/Cola (1984)/cola.mkv", "The Thing/movie.mkv");
    const held = createBarrier();
    context.tmdb.holds.set("/3/search/movie", held);

    await context.scanner.start(rootFixture.id);
    await held.reached;
    await typeFolder(context, "Films", "show");
    held.release();
    await waitForScanEnd(context);

    await expect(types(context)).resolves.toMatchObject({
      "Films/Cola (1984)/cola.mkv": "show",
    });
    await expect(counts(context)).resolves.toMatchObject({ notLookedUp: 1 });
  });

  it("resolves a file again however it enters or returns to the catalog", async () => {
    const files = [
      "Ads/moved.mkv",
      "Ads/gone.mkv",
      "Ads/deleted.mkv",
      "Ads/kept.mkv",
      "Films/first.mkv",
    ];
    const context = await setupEnrichmentScan({ files, key: false });
    const { db } = context;
    await scanToEnd(context);
    await typeFolder(context, "Films", "promo");
    await typeFile(context, "Ads/kept.mkv", "bumper");
    await typeFile(context, "Ads/deleted.mkv", "bumper");
    // One file moves to a typed folder, one goes missing, and one is deleted.
    files.splice(0, 2, "Films/moved.mkv");
    await scanToEnd(context);
    await removeFromCatalog(
      db,
      { mediaItemIds: [await itemId(context, "Ads/deleted.mkv")] },
      1,
    );
    await typeFolder(context, "Ads", "commercial");
    files.push("Ads/gone.mkv");
    // As a scan before clip types were read left a file.
    await db
      .updateTable("media_items")
      .set({ effective_clip_type: "show" })
      .where("path", "=", join(ROOT, "Films/first.mkv"))
      .execute();

    await scanToEnd(context);

    await expect(types(context)).resolves.toEqual({
      "Ads/moved.mkv": "commercial",
      "Ads/gone.mkv": "commercial",
      "Ads/deleted.mkv": "commercial",
      "Ads/kept.mkv": "bumper",
      "Films/first.mkv": "promo",
      "Films/moved.mkv": "promo",
    });
  });
});

describe("clip types after a scan", () => {
  it("skips a clip in every lookup retry", async () => {
    const context = await scannedWithFailures([ALIEN, "Alien (1979)/ad.mkv"]);
    await typeFile(context, "Alien (1979)/ad.mkv", "commercial");
    const ad = await itemId(context, "Alien (1979)/ad.mkv");
    await expect(counts(context)).resolves.toMatchObject({ failedLookups: 1 });

    const item = await retryToEnd(context, { scope: "item", mediaItemId: ad });
    expect(item).toMatchObject({ phase: "completed", lookupCount: 0 });

    const folder = await retryToEnd(context, {
      scope: "folder",
      mediaItemId: ad,
    });
    expect(folder.lookupCount).toBe(1);

    await typeFile(context, ALIEN, "filler");
    const outstanding = await retryToEnd(context, {
      scope: "outstanding",
      mediaRootId: rootFixture.id,
    });
    expect(outstanding.lookupCount).toBe(0);
  });

  it("drops a retry's answer for a file typed as a clip meanwhile", async () => {
    const context = await scannedWithFailures([ALIEN]);
    const held = createBarrier();
    context.tmdb.holds.set("/3/search/movie", held);

    await context.scanner.retry({
      scope: "outstanding",
      mediaRootId: rootFixture.id,
    });
    await held.reached;
    await typeFile(context, ALIEN, "commercial");
    held.release();
    await waitForScanEnd(context);

    await expect(matchDecisions(context)).resolves.toMatchObject([
      { file: ALIEN, state: "unmatched" },
    ]);
  });

  it("keeps a match through a change to clip and back, asking TMDB nothing", async () => {
    const context = await setupEnrichmentScan({ files: [ALIEN] });
    await scanToEnd(context);
    context.tmdb.requests.length = 0;

    await typeFile(context, ALIEN, "filler");
    await scanToEnd(context);
    await expect(counts(context)).resolves.toMatchObject({
      items: 1,
      shows: 0,
      matched: 0,
    });
    await typeFile(context, ALIEN, null);
    await scanToEnd(context);

    expect(context.tmdb.requests).toEqual([]);
    await expect(counts(context)).resolves.toMatchObject({ matched: 1 });
    await expect(
      context.db.selectFrom("content_facts").select("title").execute(),
    ).resolves.toEqual([{ title: "Alien" }]);
  });

  it("counts and looks up a file that stops being a clip", async () => {
    const context = await setupEnrichmentScan({ files: [ALIEN] });
    await typeFolder(context, "", "commercial");
    await scanToEnd(context);
    await expect(counts(context)).resolves.toMatchObject({ notLookedUp: 0 });

    await typeFolder(context, "", "show");
    await expect(counts(context)).resolves.toMatchObject({ notLookedUp: 1 });
    await scanToEnd(context);

    await expect(matchDecisions(context)).resolves.toMatchObject([
      { file: ALIEN, state: "matched" },
    ]);
  });
});
