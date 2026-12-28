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
    // Without the shorter last gap, one gap is left.
    expect(usableChapterMarks(marksAt(0, 5, 8), facts)).toEqual(marksAt(5, 8));
    // Only the last gap may be the odd one, and only when it is shorter.
    expect(usableChapterMarks(marksAt(0, 3.5, 8.5, 13.5), facts)).toEqual(
      marksAt(3.5, 8.5, 13.5),
    );
    expect(usableChapterMarks(marksAt(0, 5, 10, 18), facts)).toEqual(
      marksAt(5, 10, 18),
    );
    expect(usableChapterMarks(marksAt(0, 5), facts)).toEqual(marksAt(5));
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
