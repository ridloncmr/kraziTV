import { describe, expect, it } from "vitest";

import { checkRounds, pictureWindows } from "./choose-windows.js";

// Silences already ranked, told apart by when they start.
const ranked = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    startMs: 1_000_000 - index * 10_000,
    endMs: 1_000_500 - index * 10_000,
    deepMs: 400,
  }));

describe("checkRounds", () => {
  it("checks a show's 10 deepest silences before the rest", () => {
    const silences = ranked(12);

    expect(checkRounds(silences, false)).toEqual([
      silences.slice(0, 10),
      silences.slice(10),
    ]);
  });

  it("has no second round for a show with 10 silences", () => {
    expect(checkRounds(ranked(10), false)).toEqual([ranked(10)]);
  });

  it("checks all of a movie's silences at once", () => {
    expect(checkRounds(ranked(12), true)).toEqual([ranked(12)]);
  });

  it.each([true, false])("has no round without silences", (isMovie) => {
    expect(checkRounds([], isMovie)).toEqual([]);
  });
});

describe("pictureWindows", () => {
  it("reaches 1.5 s to each side, but not before the file starts", () => {
    expect(
      pictureWindows([
        { startMs: 200_000, endMs: 200_500 },
        { startMs: 1_000, endMs: 2_000 },
      ]),
    ).toEqual([
      { startMs: 0, endMs: 3_500 },
      { startMs: 198_500, endMs: 202_000 },
    ]);
  });

  it("merges overlapping windows and keeps the others apart", () => {
    expect(
      pictureWindows([
        { startMs: 203_000, endMs: 203_500 },
        { startMs: 200_000, endMs: 200_500 },
        { startMs: 206_501, endMs: 207_000 },
      ]),
    ).toEqual([
      { startMs: 198_500, endMs: 205_000 },
      { startMs: 205_001, endMs: 208_500 },
    ]);
  });
});
