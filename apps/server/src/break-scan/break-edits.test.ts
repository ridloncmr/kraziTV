import { BreakDetectionError, type ChapterMark } from "@krazitv/media";
import { afterEach, describe, expect, it } from "vitest";

import { removeFromCatalog } from "../catalog-removal/writes/remove-from-catalog.js";
import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import {
  FADE,
  FOUND,
  MARK,
  MINUTE,
  setUpBreakScans,
} from "../testing/break-scan-setup.js";
import {
  FIXTURE_TIME,
  insertTitledItems,
  titledItemFixture,
} from "../testing/catalog-fixtures.js";
import { countQueries } from "../testing/query-counter.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";
import type { BreakEdit } from "./contracts.js";
import { summarizeBreaks } from "./persistence/read-item-breaks.js";

afterEach(cleanUpTestEnvironment);

const OWN = 60 * MINUTE;

/**
 * Starts a service whose item "a" has one chapter mark unless given others,
 * with short edit and check calls.
 */
async function setup(marks: ChapterMark[] = [MARK]) {
  const context = await setUpBreakScans();
  const { service, detector } = context;
  await context.readChapters("a", marks);
  /** Checks "a", finding these candidates. */
  const check = async (candidates = FOUND.candidates) => {
    const count = detector.started.length + 1;
    await service.request("a");
    (await context.started(count)).resolve({ ...FOUND, candidates });
    return context.settled("a");
  };
  const edit = async (...edits: BreakEdit[]) => {
    for (const one of edits) {
      await expect(service.edit("a", one)).resolves.toEqual({ kind: "edited" });
    }
  };
  /** The instants and origins of the breaks "a" has now. */
  const points = async () =>
    (await service.read("a"))?.breakPoints.map(({ instantMs, origin }) => [
      instantMs,
      origin,
    ]);
  return { ...context, check, edit, points };
}

/** The same pause as a rescan may find it, a little to one side. */
const shifted = (instantMs: number) => ({
  ...FADE,
  instantMs: instantMs + 200,
});

describe("the owner's break edits", () => {
  it("work on a file never checked, which stays unchecked", async () => {
    const { service, edit, points } = await setup();

    await edit(
      { kind: "add", instantMs: OWN },
      { kind: "remove", instantMs: MARK.startMs },
    );

    await expect(points()).resolves.toEqual([[OWN, "owner"]]);
    await expect(service.read("a")).resolves.toMatchObject({
      state: "unchecked",
      finishedAt: null,
      isEdited: true,
    });
  });

  it("outlast a rescan that finds every removed break again to one side", async () => {
    const { edit, points, check } = await setup();
    await check();
    await edit(
      { kind: "add", instantMs: OWN },
      { kind: "remove", instantMs: FADE.instantMs },
      { kind: "remove", instantMs: MARK.startMs },
    );

    await check([
      shifted(FADE.instantMs),
      shifted(MARK.startMs),
      shifted(OWN),
      { ...FADE, instantMs: 90 * MINUTE },
    ]);

    await expect(points()).resolves.toEqual([
      [OWN, "owner"],
      [90 * MINUTE, "found"],
    ]);
  });

  it("are kept when made while the file is being checked", async () => {
    const context = await setup();
    await context.service.request("a");
    const check = await context.started(1);
    await context.edit(
      { kind: "remove", instantMs: FADE.instantMs },
      { kind: "keep_whole", keepWhole: true },
    );
    check.resolve(FOUND);
    await expect(context.settled("a")).resolves.toMatchObject({
      state: "checked",
      noBreaks: true,
      breakPoints: [],
    });

    await context.edit({ kind: "keep_whole", keepWhole: false });
    await expect(context.points()).resolves.toEqual([
      [MARK.startMs, "chapter"],
    ]);
  });

  it("move a found break and one of the owner's, leaving nothing behind", async () => {
    const { edit, points, check } = await setup();
    await check([FADE]);
    const near = FADE.instantMs + 1_000;

    await edit({ kind: "move", fromMs: FADE.instantMs, toMs: near });
    await expect(points()).resolves.toEqual([
      [near, "owner"],
      [MARK.startMs, "chapter"],
    ]);
    await edit({ kind: "move", fromMs: near, toMs: OWN });
    await expect(points()).resolves.toEqual([
      [MARK.startMs, "chapter"],
      [OWN, "owner"],
    ]);
    await edit({ kind: "move", fromMs: OWN, toMs: OWN });
    await expect(points()).resolves.toContainEqual([OWN, "owner"]);
  });

  it("leave nothing behind when a break is moved on after a rescan found it beside its place", async () => {
    const { edit, points, check } = await setup();
    await check([FADE]);
    await edit({ kind: "add", instantMs: FADE.instantMs });
    await check([shifted(FADE.instantMs)]);

    await edit({ kind: "move", fromMs: FADE.instantMs, toMs: OWN });

    await expect(points()).resolves.toEqual([
      [MARK.startMs, "chapter"],
      [OWN, "owner"],
    ]);
  });

  it("give back a found break that another was moved past, with checks in between", async () => {
    const { edit, points, check } = await setup();
    const neighbor = { ...FADE, instantMs: FADE.instantMs + 5 * MINUTE };
    await check([FADE, neighbor]);
    const near = neighbor.instantMs - 1_000;

    await edit({ kind: "move", fromMs: FADE.instantMs, toMs: near });
    await check([shifted(FADE.instantMs), shifted(neighbor.instantMs)]);
    await expect(points()).resolves.toEqual([
      [near, "owner"],
      [MARK.startMs, "chapter"],
    ]);
    // Back onto its own place, whose removal must outlast it.
    await edit({ kind: "move", fromMs: near, toMs: FADE.instantMs });
    await check([FADE, neighbor]);
    await expect(points()).resolves.toEqual([
      [FADE.instantMs, "owner"],
      [neighbor.instantMs, "found"],
      [MARK.startMs, "chapter"],
    ]);
    await edit({ kind: "move", fromMs: FADE.instantMs, toMs: OWN });

    await expect(points()).resolves.toEqual([
      [neighbor.instantMs, "found"],
      [MARK.startMs, "chapter"],
      [OWN, "owner"],
    ]);
  });

  it("give back a chapter's break that another was moved past", async () => {
    const { edit, points } = await setup();
    const near = MARK.startMs + 1_000;

    await edit(
      { kind: "add", instantMs: near },
      { kind: "move", fromMs: near, toMs: OWN },
    );

    await expect(points()).resolves.toEqual([
      [MARK.startMs, "chapter"],
      [OWN, "owner"],
    ]);
  });

  it("leave nothing behind beside an evenly spaced mark, which is no break", async () => {
    const { edit, points, check } = await setup(
      Array.from({ length: 20 }, (_, index) => ({
        startMs: index * 5 * MINUTE,
        title: null,
      })),
    );
    const near = FADE.instantMs + 2_000;
    await edit({ kind: "add", instantMs: near });
    await check([shifted(near)]);

    await edit({ kind: "move", fromMs: near, toMs: OWN });

    await expect(points()).resolves.toEqual([[OWN, "owner"]]);
  });

  it("let the owner accept a possible break, take it back, and change their mind", async () => {
    const { service, edit, points, check } = await setup();
    const possible = { ...FADE, silenceMs: null };
    await check([possible]);
    const trustOf = async () =>
      (await service.read("a"))?.breakPoints.find(
        ({ instantMs }) => instantMs === possible.instantMs,
      )?.trust;
    await expect(trustOf()).resolves.toBe("possible");

    await edit({ kind: "add", instantMs: possible.instantMs });
    await expect(trustOf()).resolves.toBe("trusted");
    await edit({ kind: "remove", instantMs: possible.instantMs });
    await expect(points()).resolves.toEqual([[MARK.startMs, "chapter"]]);
    await edit({ kind: "add", instantMs: possible.instantMs });
    await expect(trustOf()).resolves.toBe("trusted");
  });

  it("are all undone at once, back to what was found", async () => {
    const { service, edit, check } = await setup();
    const found = await check();
    await edit(
      { kind: "add", instantMs: OWN },
      { kind: "remove", instantMs: FADE.instantMs },
      { kind: "keep_whole", keepWhole: true },
    );

    await edit({ kind: "undo_all" });

    await expect(service.read("a")).resolves.toEqual(found);
  });

  it("go with an item removed from the catalog, which takes no more", async () => {
    const { db, service, edit } = await setup();
    await edit({ kind: "add", instantMs: OWN });

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["a"] }, FIXTURE_TIME),
    );

    await expect(
      service.edit("a", { kind: "add", instantMs: OWN }),
    ).resolves.toEqual({ kind: "not_found" });
    await expect(
      db.selectFrom("media_break_edits").selectAll().execute(),
    ).resolves.toEqual([]);
  });
});

describe("the file-changed mark", () => {
  it("shows once the file changes after an edit, until the next edit", async () => {
    const context = await setup();
    const { service, edit } = context;
    const isMarked = async () => (await service.read("a"))?.isFileChanged;
    await edit({ kind: "add", instantMs: OWN });
    await expect(isMarked()).resolves.toBe(false);

    await context.catalogNewVersion();
    await expect(isMarked()).resolves.toBe(true);
    // The check is of the new file, but the edits are still of the old one.
    context.detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.check();
    await expect(isMarked()).resolves.toBe(true);
    await expect(context.points()).resolves.toContainEqual([OWN, "owner"]);

    await edit({ kind: "remove", instantMs: FADE.instantMs });
    await expect(isMarked()).resolves.toBe(false);
  });

  it("goes when the edits are undone", async () => {
    const context = await setup();
    await context.edit({ kind: "add", instantMs: OWN });
    await context.catalogNewVersion();

    await context.edit({ kind: "undo_all" });

    await expect(context.service.read("a")).resolves.toMatchObject({
      isFileChanged: false,
      isEdited: false,
    });
  });

  it("never shows for a file changed before its edits, or with none", async () => {
    const context = await setup();
    await context.check();
    await context.catalogNewVersion();
    await expect(context.service.read("a")).resolves.toMatchObject({
      isFileChanged: false,
    });

    await context.edit({ kind: "add", instantMs: OWN });

    await expect(context.service.read("a")).resolves.toMatchObject({
      isFileChanged: false,
    });
  });

  it("waits while the file is kept whole, which moves no break", async () => {
    const context = await setup();
    await context.edit({ kind: "add", instantMs: OWN });
    await context.catalogNewVersion();

    await context.edit({ kind: "keep_whole", keepWhole: true });
    await expect(context.service.read("a")).resolves.toMatchObject({
      isFileChanged: false,
    });
    await context.edit({ kind: "keep_whole", keepWhole: false });

    await expect(context.service.read("a")).resolves.toMatchObject({
      isFileChanged: true,
    });
  });
});

describe("a file with enough chapter marks", () => {
  const SECOND_MARK = { startMs: 70 * MINUTE, title: "Act Three" };
  const MARKS_ONLY = {
    usesChapterMarks: true,
    breakPoints: [
      { instantMs: MARK.startMs, origin: "chapter" },
      { instantMs: SECOND_MARK.startMs, origin: "chapter" },
    ],
  };
  const WITH_FOUND = {
    usesChapterMarks: false,
    breakPoints: [
      { instantMs: FADE.instantMs, origin: "found", trust: "trusted" },
      ...MARKS_ONLY.breakPoints,
    ],
  };

  /** Starts the service with enough marks on "a", and a call that fails a check. */
  async function setUpMarked() {
    const context = await setUpBreakScans();
    const { service, detector } = context;
    await context.readChapters("a", [MARK, SECOND_MARK]);
    const start = async () => {
      const count = detector.started.length + 1;
      await service.request("a");
      return context.started(count);
    };
    const check = async () => {
      (await start()).resolve(FOUND);
      return context.settled("a");
    };
    const failCheck = async () => {
      (await start()).reject(new BreakDetectionError("FFmpeg failed"));
      return context.settled("a");
    };
    /** Replaces "a" on disk and in the catalog. */
    const replaceFile = async () => {
      detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
      await context.catalogNewVersion();
    };
    return { ...context, check, failCheck, replaceFile };
  }

  it("uses them until a check succeeds, and a later failure changes nothing", async () => {
    const { check, failCheck } = await setUpMarked();

    await expect(failCheck()).resolves.toMatchObject(MARKS_ONLY);
    await expect(check()).resolves.toMatchObject(WITH_FOUND);
    await expect(failCheck()).resolves.toMatchObject(WITH_FOUND);
  });

  it("uses only them once the checked file is replaced, until the new one is checked", async () => {
    const { db, service, check, failCheck, replaceFile } = await setUpMarked();
    await check();

    await replaceFile();

    await expect(service.read("a")).resolves.toMatchObject(MARKS_ONLY);
    expect((await summarizeBreaks(db, ["a"])).get("a")).toEqual({
      trustedCount: 2,
      usesChapterMarks: true,
      isChecked: false,
    });
    // The failure is of the new file, so the old result still does not count.
    await expect(failCheck()).resolves.toMatchObject(MARKS_ONLY);
    await expect(check()).resolves.toMatchObject(WITH_FOUND);
  });

  it("leaves nothing behind an edit beside a break only its earlier version had", async () => {
    const { service, check, replaceFile } = await setUpMarked();
    await check();
    await replaceFile();
    const near = FADE.instantMs - 1_000;
    await service.edit("a", { kind: "add", instantMs: near });
    await service.edit("a", { kind: "move", fromMs: near, toMs: OWN });

    await expect(check()).resolves.toMatchObject({
      breakPoints: [
        { instantMs: MARK.startMs, origin: "chapter" },
        { instantMs: OWN, origin: "owner" },
        { instantMs: SECOND_MARK.startMs, origin: "chapter" },
      ],
    });
  });
});

describe("a replaced file without enough chapter marks", () => {
  it("keeps the breaks found before until a check of it succeeds", async () => {
    const context = await setup();
    await context.check([FADE]);
    const before = await context.points();
    await context.catalogNewVersion();
    await expect(context.points()).resolves.toEqual(before);

    context.detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.service.request("a");
    (await context.started(2)).reject(new BreakDetectionError("FFmpeg failed"));

    await expect(context.settled("a")).resolves.toMatchObject({
      state: "failed",
      usesChapterMarks: false,
    });
    await expect(context.points()).resolves.toEqual(before);
  });
});

describe("summarizeBreaks", () => {
  it("agrees with each item's own breaks across a mixed library", async () => {
    const context = await setup();
    const { db, service } = context;
    const TWO_MARKS = [MARK, { startMs: 70 * MINUTE, title: null }];
    await context.check([FADE, { ...FADE, instantMs: OWN, silenceMs: null }]);
    await db
      .insertInto("media_items")
      .values([
        ...["marked", "marks-removed", "whole", "movie", "bare"].map((id) =>
          titledItemFixture(id),
        ),
        titledItemFixture("unprobed", {
          status: "probe_failed",
          probe_error: "ffprobe failed",
          duration_ms: null,
          has_audio: null,
          has_video: null,
        }),
        titledItemFixture("removed", { removed_at: FIXTURE_TIME }),
      ])
      .execute();
    await db
      .insertInto("content_facts")
      .values({ media_item_id: "movie", content_type: "movie", genres: "[]" })
      .execute();
    for (const id of ["marked", "marks-removed", "whole", "movie"]) {
      await context.readChapters(id, TWO_MARKS);
    }
    await service.edit("bare", { kind: "add", instantMs: OWN });
    await service.edit("whole", { kind: "keep_whole", keepWhole: true });
    for (const { startMs } of TWO_MARKS) {
      await service.edit("marks-removed", {
        kind: "remove",
        instantMs: startMs,
      });
    }
    const ids = [
      "a",
      "b",
      "marked",
      "marks-removed",
      "whole",
      "movie",
      "bare",
      "unprobed",
    ];

    const summaries = await summarizeBreaks(db, [...ids, "removed", "unknown"]);

    expect(Object.fromEntries(summaries)).toEqual({
      a: { trustedCount: 2, usesChapterMarks: false, isChecked: true },
      b: { trustedCount: 0, usesChapterMarks: false, isChecked: false },
      marked: { trustedCount: 2, usesChapterMarks: true, isChecked: false },
      "marks-removed": {
        trustedCount: 0,
        usesChapterMarks: true,
        isChecked: false,
      },
      whole: { trustedCount: 0, usesChapterMarks: true, isChecked: false },
      movie: { trustedCount: 2, usesChapterMarks: true, isChecked: false },
      bare: { trustedCount: 1, usesChapterMarks: false, isChecked: false },
      unprobed: { trustedCount: 0, usesChapterMarks: false, isChecked: false },
    });
    for (const id of ids) {
      const breaks = await service.read(id);
      expect(summaries.get(id)).toEqual({
        trustedCount: breaks?.breakPoints.filter(
          ({ trust }) => trust === "trusted",
        ).length,
        usesChapterMarks: breaks?.usesChapterMarks,
        isChecked: breaks?.isChecked,
      });
    }
  });

  it("runs as many statements for a thousand items as for one", async () => {
    const { db } = await setup();
    const ids = Array.from({ length: 1_000 }, (_, index) => `item-${index}`);
    await insertTitledItems(db, ids);
    const statementsFor = async (some: readonly string[]) => {
      const counter = countQueries(db);
      const summaries = await summarizeBreaks(counter.db, some);
      expect(summaries.size).toBe(some.length);
      return counter.count();
    };

    const forOne = await statementsFor(ids.slice(0, 1));

    expect(forOne).toBeGreaterThan(0);
    await expect(statementsFor(ids)).resolves.toBe(forOne);
  });
});
