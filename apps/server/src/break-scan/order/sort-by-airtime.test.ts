import { describe, expect, it } from "vitest";

import { sortByAirtime } from "./sort-by-airtime.js";

describe("sortByAirtime", () => {
  it("puts the soonest first and what is not scheduled last, keeping ties in order", () => {
    const files = [
      { mediaItemId: "unscheduled-1", nextAirsAt: null },
      { mediaItemId: "later", nextAirsAt: 9_000 },
      { mediaItemId: "unscheduled-2", nextAirsAt: null },
      { mediaItemId: "sooner-1", nextAirsAt: 1_000 },
      { mediaItemId: "sooner-2", nextAirsAt: 1_000 },
    ];

    expect(sortByAirtime(files).map(({ mediaItemId }) => mediaItemId)).toEqual([
      "sooner-1",
      "sooner-2",
      "later",
      "unscheduled-1",
      "unscheduled-2",
    ]);
  });
});
