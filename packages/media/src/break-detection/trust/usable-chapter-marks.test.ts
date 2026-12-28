import { describe, expect, it } from "vitest";

import {
  hasEnoughChapterMarks,
  usableChapterMarks,
} from "./usable-chapter-marks.js";

const MINUTE_MS = 60_000;

// Marks at these minutes, untitled.
const marksAt = (...minutes: number[]) =>
  minutes.map((minute) => ({ startMs: minute * MINUTE_MS, title: null }));

describe("usableChapterMarks", () => {
  it.each([
    { name: "3 minutes of a show", isMovie: false, edge: 3 },
    { name: "15 minutes of a movie", isMovie: true, edge: 15 },
  ])("ignores marks in the first and last $name", ({ isMovie, edge }) => {
    const facts = { durationMs: 90 * MINUTE_MS, isMovie };

    expect(
      usableChapterMarks(
        marksAt(0, edge, edge + 0.1, 40, 90 - edge - 0.1, 90 - edge, 89),
        facts,
      ),
    ).toEqual(marksAt(edge + 0.1, 40, 90 - edge - 0.1));
  });

  it("uses no mark of a file whose marks are evenly spaced", () => {
    const facts = { durationMs: 22 * MINUTE_MS, isMovie: false };

    expect(usableChapterMarks(marksAt(0, 5, 10, 15, 20), facts)).toEqual([]);
    // Each snapped to a frame of its own, and listed out of order.
    expect(
      usableChapterMarks(
        [600_040, 0, 299_980].map((startMs) => ({ startMs, title: null })),
        facts,
      ),
    ).toEqual([]);
  });

  // Real files, whose marks fall on a keyframe near every 5 or 25 minutes.
  it.each([
    {
      name: "gaps about 2 seconds apart",
      facts: { durationMs: 7_561_641, isMovie: true },
      starts: [0, 1_499_498, 2_999_997, 4_499_495, 6_000_995, 7_500_493],
    },
    {
      name: "a first mark before the file starts",
      facts: { durationMs: 1_424_363, isMovie: false },
      starts: [-300_383, 0, 299_800, 600_100, 899_899],
    },
    {
      name: "a shorter gap before the last mark",
      facts: { durationMs: 2_924_181, isMovie: false },
      starts: [
        0, 300_342, 600_600, 900_900, 1_201_325, 1_501_583, 1_801_883,
        2_102_100, 2_402_400, 2_702_783, 2_888_969,
      ],
    },
    {
      name: "an extra mark near the start",
      facts: { durationMs: 2_922_218, isMovie: false },
      starts: [
        0, 55_097, 300_425, 600_683, 900_900, 1_201_283, 1_501_500, 1_801_800,
        2_102_142, 2_402_442, 2_702_700, 2_886_967,
      ],
    },
    {
      name: "two extra marks at the end",
      facts: { durationMs: 2_935_210, isMovie: false },
      starts: [
        0, 300_300, 600_683, 901_025, 1_201_242, 1_501_542, 1_801_842,
        2_102_225, 2_402_483, 2_702_742, 2_889_970, 2_924_964,
      ],
    },
    // Made up: none of the files read so far has one of these patterns.
    {
      name: "an extra mark less than a minute before one of them",
      facts: { durationMs: 22 * MINUTE_MS, isMovie: false },
      starts: [0, 270_000, 300_000, 600_000, 900_000, 1_200_000],
    },
    {
      name: "one every minute, each up to half a second late",
      facts: { durationMs: 22 * MINUTE_MS, isMovie: false },
      starts: [
        0, 60_144, 120_413, 180_182, 240_439, 300_242, 360_254, 420_116,
        480_050, 540_399, 600_437, 660_131, 720_379, 780_170, 840_431, 900_217,
        960_000, 1_020_010, 1_080_016, 1_140_279, 1_200_148, 1_260_404,
      ],
    },
    {
      name: "one every 30 seconds, each on the frame before",
      facts: { durationMs: 28 * MINUTE_MS, isMovie: false },
      starts: Array.from({ length: 56 }, (_, index) => {
        const frameMs = 1001 / 24;
        return Math.round(Math.floor((index * 30_000) / frameMs) * frameMs);
      }),
    },
  ])("uses no mark a tool wrote with $name", ({ facts, starts }) => {
    const chapters = starts.map((startMs) => ({ startMs, title: null }));

    expect(usableChapterMarks(chapters, facts)).toEqual([]);
  });

  it("keeps marks that are only roughly even, or too few to tell", () => {
    const facts = { durationMs: 22 * MINUTE_MS, isMovie: false };

    // Gaps differing by 2 seconds are even; by 3 they are not.
    const second = 1 / 60;
    expect(usableChapterMarks(marksAt(0, 5, 10 + 2 * second), facts)).toEqual(
      [],
    );
    expect(usableChapterMarks(marksAt(0, 5, 10 + 3 * second), facts)).toEqual(
      marksAt(5, 10 + 3 * second),
    );
    expect(usableChapterMarks(marksAt(0, 5), facts)).toEqual(marksAt(5));
  });

  it.each([
    { pattern: "three of five", minutes: [0, 5, 10, 15, 22, 31], even: true },
    { pattern: "three of six", minutes: [0, 5, 10, 15, 22, 31, 39.5] },
    { pattern: "two of three", minutes: [0, 5, 10, 13] },
    // Each gap is near the next, but the first and last are 4 seconds apart.
    { pattern: "a drift", minutes: [0, 5, 10 + 2 / 60, 15 + 6 / 60] },
  ])(
    "needs three alike gaps that are most of them: $pattern",
    ({ minutes, even = false }) => {
      const facts = { durationMs: 60 * MINUTE_MS, isMovie: false };

      expect(usableChapterMarks(marksAt(...minutes), facts)).toEqual(
        even ? [] : marksAt(...minutes.slice(1)),
      );
    },
  );

  it("needs the alike gaps to cover a third of the marked time", () => {
    const facts = { durationMs: 60 * MINUTE_MS, isMovie: false };
    const below = marksAt(4, 9, 14, 19, 34, 49.1);

    // Three gaps of 5 minutes, in 45 minutes and then in 45.1.
    expect(usableChapterMarks(marksAt(4, 9, 14, 19, 34, 49), facts)).toEqual(
      [],
    );
    expect(usableChapterMarks(below, facts)).toEqual(below);
  });

  it("sees no pattern in the short gaps between paired marks", () => {
    const facts = { durationMs: 44 * MINUTE_MS, isMovie: false };
    // Each pause marked twice, then each marked where it starts and ends.
    const twice = marksAt(4, 4, 11, 11, 19, 19, 30, 30);
    const bothEnds = marksAt(4, 4.1, 11, 11.1, 19, 19.1, 30, 30.1);

    expect(usableChapterMarks(twice, facts)).toEqual(twice);
    expect(usableChapterMarks(bothEnds, facts)).toEqual(bothEnds);
    // Even marks are still even when each is there twice.
    expect(
      usableChapterMarks(marksAt(5, 5, 10, 10, 15, 15, 20, 20), facts),
    ).toEqual([]);
  });
});

describe("hasEnoughChapterMarks", () => {
  it.each([
    { minutes: 29, marks: marksAt(0), enough: false },
    { minutes: 29, marks: marksAt(0, 12), enough: true },
    { minutes: 30, marks: marksAt(0, 12), enough: false },
    { minutes: 31, marks: marksAt(0, 12), enough: false },
    { minutes: 31, marks: marksAt(0, 12, 20), enough: true },
    // Only the end of the opening titles is usable.
    { minutes: 44, marks: marksAt(0, 3.5, 43), enough: false },
    { minutes: 44, marks: marksAt(0, 10, 20, 30, 40), enough: false },
    // Marks up to 60 seconds apart give one break, in whatever order.
    { minutes: 78, marks: marksAt(8.9, 9.7), enough: false },
    { minutes: 78, marks: marksAt(10, 9), enough: false },
    { minutes: 78, marks: marksAt(9, 9), enough: false },
    { minutes: 78, marks: marksAt(9, 10.1), enough: true },
    { minutes: 78, marks: marksAt(9, 9.9, 10.5), enough: true },
    { minutes: 29, marks: marksAt(9, 9.9), enough: true },
  ])(
    "says $enough for $marks.length marks in $minutes minutes",
    ({ minutes, marks, enough }) => {
      expect(
        hasEnoughChapterMarks(marks, {
          durationMs: minutes * MINUTE_MS,
          isMovie: false,
        }),
      ).toBe(enough);
    },
  );
});
