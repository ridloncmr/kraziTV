// CLOCK-015: which of a file's break points a program can hold a break at.
import { describe, expect, it } from "vitest";

import { toProgramBreakPoints } from "./program-break-points.js";

const MINUTE = 60_000;
const LENGTH = 22 * MINUTE;

const FADE = { blackMs: 900, silenceMs: 800 };
const NOTHING_FOUND = { blackMs: 0, silenceMs: null };

const owner = (
  instantMs: number,
  evidence: typeof FADE | typeof NOTHING_FOUND = NOTHING_FOUND,
) => ({
  instantMs,
  origin: "owner" as const,
  ...evidence,
});
const found = (instantMs: number, evidence: Partial<typeof FADE> = {}) => ({
  instantMs,
  origin: "found" as const,
  ...FADE,
  ...evidence,
});
const mark = (instantMs: number) => ({
  instantMs,
  origin: "chapter" as const,
  ...NOTHING_FOUND,
});

describe("a program's break points", () => {
  it("say what each was trusted for", () => {
    expect(
      toProgramBreakPoints(
        [
          found(MINUTE),
          { ...mark(2 * MINUTE), silenceMs: 500 },
          mark(3 * MINUTE),
          owner(4 * MINUTE, FADE),
        ],
        LENGTH,
      ),
    ).toEqual([
      { offsetMs: MINUTE, evidence: "black_or_silence" },
      { offsetMs: 2 * MINUTE, evidence: "black_or_silence" },
      { offsetMs: 3 * MINUTE, evidence: "chapter_mark" },
      { offsetMs: 4 * MINUTE, evidence: "owner" },
    ]);
  });

  it.each([
    ["at the very start", 0, 3_000],
    ["2 s in", 2_000, 3_000],
    ["2 s before the end", LENGTH - 2_000, LENGTH - 3_000],
    ["at the end", LENGTH, LENGTH - 3_000],
    ["past the end of a shorter replacement", LENGTH + 60_000, LENGTH - 3_000],
  ])("move the owner's own %s in to 3 s", (_, instantMs, offsetMs) => {
    expect(toProgramBreakPoints([owner(instantMs)], LENGTH)).toEqual([
      { offsetMs, evidence: "owner" },
    ]);
  });

  it("leave out what kraziTV found within 3 s of an end, and keep it at 3 s", () => {
    expect(
      toProgramBreakPoints(
        [mark(2_000), found(3_000), mark(LENGTH - 3_000), mark(LENGTH - 2_000)],
        LENGTH,
      ),
    ).toEqual([
      { offsetMs: 3_000, evidence: "black_or_silence" },
      { offsetMs: LENGTH - 3_000, evidence: "chapter_mark" },
    ]);
  });

  it("are one where two land on one instant, and the owner's when one is", () => {
    const own = [{ offsetMs: 3_000, evidence: "owner" }];

    expect(toProgramBreakPoints([owner(1_000), owner(2_000)], LENGTH)).toEqual(
      own,
    );
    for (const points of [
      [owner(1_000), found(3_000)],
      [found(3_000), owner(1_000)],
    ]) {
      expect(toProgramBreakPoints(points, LENGTH)).toEqual(own);
    }
  });

  it("are none in a program too short to hold a break anywhere", () => {
    const middle = [owner(2_500), found(3_000)];

    expect(toProgramBreakPoints(middle, 5_999)).toEqual([]);
    expect(toProgramBreakPoints(middle, 6_000)).toEqual([
      { offsetMs: 3_000, evidence: "owner" },
    ]);
  });
});
