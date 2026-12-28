import { describe, expect, it } from "vitest";

import { discoveredFiles } from "../../testing/discovery-fixtures.js";
import type { CatalogedFiles } from "./cataloged-files.js";
import { sortListedFiles, type ListedFile } from "./sort-listed-files.js";

const NOW = 1_704_067_200_000;
const MINUTE = 60_000;
const READS = { startedAt: NOW, endedAt: NOW };
const LONG_AGO = NOW - 100 * MINUTE;
const [FILE] = discoveredFiles("Episode");

/** The file as listed, untouched for long enough unless a test says otherwise. */
function listed(
  state: { size?: number | null; modified?: number | null; changed?: number },
  file = FILE,
): ListedFile {
  const { size = 700, modified = LONG_AGO, changed = LONG_AGO } = state;
  return {
    file,
    state: {
      stamp: { fileSize: size, fileModifiedAt: modified },
      changedAt: changed,
    },
  };
}

/** A catalog holding only the file, as an unchanged probed item by default. */
function catalogWith(
  item: Partial<{
    missing: boolean;
    fileSize: number | null;
    fileModifiedAt: number | null;
  }> = {},
): CatalogedFiles {
  return {
    cataloged: new Map([
      [
        FILE.pathKey,
        { missing: false, fileSize: 700, fileModifiedAt: LONG_AGO, ...item },
      ],
    ]),
    deleted: new Set(),
  };
}

const EMPTY: CatalogedFiles = { cataloged: new Map(), deleted: new Set() };
const DELETED: CatalogedFiles = {
  cataloged: new Map(),
  deleted: new Set([FILE.pathKey]),
};
const NOT_STORED = { fileSize: null, fileModifiedAt: null };

const NEW = {
  newFiles: [FILE],
  changedFiles: [],
  seenPathKeys: [],
  recentCount: 0,
};
const CHANGED = {
  newFiles: [],
  changedFiles: [FILE],
  seenPathKeys: [],
  recentCount: 0,
};
const SEEN = {
  newFiles: [],
  changedFiles: [],
  seenPathKeys: [FILE.pathKey],
  recentCount: 0,
};
const HELD_BACK = { ...SEEN, recentCount: 1 };

describe("sortListedFiles", () => {
  it.each([
    ["a file the catalog does not hold is new", {}, EMPTY, NEW],
    [
      "a missing file that is back is new",
      {},
      catalogWith({ missing: true }),
      NEW,
    ],
    [
      "a missing file that is back is new with nothing stored",
      {},
      catalogWith({ missing: true, ...NOT_STORED }),
      NEW,
    ],
    ["another size is a change", { size: 701 }, catalogWith(), CHANGED],
    [
      "an older modified time is a change",
      { modified: LONG_AGO - 1 },
      catalogWith(),
      CHANGED,
    ],
    ["the same size and time is unchanged", {}, catalogWith(), SEEN],
    ["no stored state is unchanged", {}, catalogWith(NOT_STORED), SEEN],
    [
      "no stored modified time is unchanged",
      { size: 701 },
      catalogWith({ fileModifiedAt: null }),
      SEEN,
    ],
    ["a file the owner deleted is left out", {}, DELETED, SEEN],
  ])("%s", (_name, state, catalog, expected) => {
    expect(sortListedFiles([listed(state)], catalog, READS)).toEqual(expected);
  });

  describe("files that may still be copying", () => {
    const recent = NOW - 15 * MINUTE + 1;

    it.each([
      ["a new file just modified", { modified: recent }, EMPTY, HELD_BACK],
      [
        "a new file whose old modified time was copied with it",
        { changed: recent },
        EMPTY,
        HELD_BACK,
      ],
      [
        "a changed file just modified",
        { size: 701, modified: recent },
        catalogWith(),
        HELD_BACK,
      ],
      [
        "a file dated slightly ahead by a network drive",
        { modified: NOW + MINUTE },
        EMPTY,
        HELD_BACK,
      ],
      [
        "a new file whose state cannot be read",
        { size: null, modified: null },
        EMPTY,
        HELD_BACK,
      ],
    ])("holds back and counts %s", (_name, state, catalog, expected) => {
      expect(sortListedFiles([listed(state)], catalog, READS)).toEqual(
        expected,
      );
    });

    it.each([
      ["a deleted file", { modified: recent }, DELETED],
      [
        "an unchanged file whose details just changed",
        { changed: recent },
        catalogWith(),
      ],
      [
        "a cataloged file whose state cannot be read",
        { size: null, modified: null },
        catalogWith(),
      ],
    ])("keeps %s without counting it", (_name, state, catalog) => {
      expect(sortListedFiles([listed(state)], catalog, READS)).toEqual(SEEN);
    });

    it.each([
      ["fifteen minutes after its last write", NOW - 15 * MINUTE],
      ["dated far in the future", NOW + 1_000 * MINUTE],
    ])("lets go of a file %s", (_name, time) => {
      expect(
        sortListedFiles(
          [listed({ modified: time, changed: time })],
          EMPTY,
          READS,
        ),
      ).toEqual(NEW);
    });
  });

  it("sorts each file by itself, in listing order", () => {
    const [b, a, old] = discoveredFiles("b", "a", "old");
    const catalog: CatalogedFiles = {
      cataloged: new Map([
        [
          old.pathKey,
          { missing: false, fileSize: 700, fileModifiedAt: LONG_AGO },
        ],
      ]),
      deleted: new Set(),
    };

    expect(
      sortListedFiles(
        [listed({}, b), listed({}, old), listed({}, a)],
        catalog,
        READS,
      ),
    ).toEqual({
      newFiles: [b, a],
      changedFiles: [],
      seenPathKeys: [old.pathKey],
      recentCount: 0,
    });
  });
});
