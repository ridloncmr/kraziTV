import { describe, expect, it } from "vitest";

import { scheduleMedia } from "../testing/schedule-media.js";
import { seriesKey } from "./series-key.js";

describe("seriesKey", () => {
  it("is shared by a series' episodes and by no other series", () => {
    const key = (seriesTmdbId: number, seriesName: string) =>
      seriesKey(scheduleMedia("e", { seriesTmdbId, seriesName }));

    expect(key(2316, "The Office")).not.toBeNull();
    expect(key(2316, "The Office (US)")).toBe(key(2316, "The Office"));
    expect(key(2996, "The Office")).not.toBe(key(2316, "The Office"));
  });

  it("is null for a movie, and for an episode matched to no series", () => {
    expect(seriesKey(scheduleMedia("film"))).toBeNull();
    expect(
      seriesKey(scheduleMedia("e", { seriesName: "Home Videos" })),
    ).toBeNull();
  });
});
