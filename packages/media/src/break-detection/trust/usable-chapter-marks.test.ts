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

  it("keeps marks that are only roughly even, or too few to tell", () => {
    const facts = { durationMs: 22 * MINUTE_MS, isMovie: false };

    expect(usableChapterMarks(marksAt(0, 5, 10.01), facts)).toEqual(
      marksAt(5, 10.01),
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
