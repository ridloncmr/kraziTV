import { describe, expect, it } from "vitest";

import { compareWithMarks, summarize } from "./compare-with-marks.mjs";

describe("compareWithMarks", () => {
  it("finds a mark up to 3 seconds from a trusted point, on either side", () => {
    const marksMs = [300_000, 600_000, 900_000];
    const trustedMs = [297_000, 603_000, 903_001];

    expect(compareWithMarks(marksMs, trustedMs)).toEqual({
      foundMs: [300_000, 600_000],
      missedMs: [900_000],
      onMarkMs: [297_000, 603_000],
      unmatchedMs: [903_001],
    });
  });

  it("counts one point as finding both marks beside it", () => {
    const comparison = compareWithMarks([300_000, 304_000], [302_000]);

    expect(comparison.foundMs).toEqual([300_000, 304_000]);
    expect(comparison.onMarkMs).toEqual([302_000]);
  });

  it("misses every mark of a file with nothing trusted", () => {
    expect(compareWithMarks([300_000], []).missedMs).toEqual([300_000]);
  });
});

describe("summarize", () => {
  it("weighs files by their marks and points, not evenly", () => {
    const summary = summarize([
      compareWithMarks([300_000, 600_000, 900_000], [300_000, 600_000]),
      compareWithMarks([300_000], [450_000]),
      compareWithMarks([300_000], []),
    ]);

    expect(summary).toEqual({
      files: 3,
      withoutBreaks: 1,
      withoutBreaksShare: 1 / 3,
      marks: 5,
      found: 2,
      foundShare: 0.4,
      trusted: 3,
      onMark: 2,
      onMarkShare: 2 / 3,
    });
  });

  it("gives no share when there is nothing to take one of", () => {
    const { foundShare, onMarkShare } = summarize([]);

    expect(foundShare).toBeNull();
    expect(onMarkShare).toBeNull();
  });
});
