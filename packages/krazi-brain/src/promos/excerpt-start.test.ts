import { describe, expect, it } from "vitest";

import { PROMO_LENGTH_MS } from "./contracts.js";
import { excerptStart } from "./excerpt-start.js";

const MINUTE = 60_000;

describe("where an excerpt starts", () => {
  it("is just after a trusted break point", () => {
    expect(excerptStart(30 * MINUTE, [8 * MINUTE])).toBe(8 * MINUTE + 1000);
  });

  it("is after the earliest break point in range, in whatever order they come", () => {
    const points = [20, 9, 5, 1].map((minute) => minute * MINUTE);
    expect(excerptStart(30 * MINUTE, points)).toBe(5 * MINUTE + 1000);
  });

  it("is a quarter of the way in without a break point", () => {
    expect(excerptStart(30 * MINUTE, [])).toBe(7.5 * MINUTE);
  });

  it.each([
    ["before 10%", 3 * MINUTE - 1, 7.5 * MINUTE],
    ["at 10%", 3 * MINUTE, 3 * MINUTE + 1000],
    ["the last with room before 40%", 12 * MINUTE - 16_000, 11.75 * MINUTE],
    ["without room before 40%", 12 * MINUTE - 15_999, 7.5 * MINUTE],
  ])("judges a break point %s", (_, point, expected) => {
    expect(excerptStart(30 * MINUTE, [point])).toBe(expected);
  });

  it("never starts before 10% or ends after 40%, whatever the length", () => {
    for (let durationMs = 2 * MINUTE; durationMs < 240 * MINUTE;) {
      const everySecond = Array.from(
        { length: Math.floor(durationMs / 1000) },
        (_, second) => second * 1000,
      );
      const pointSets = [
        [],
        everySecond,
        // Alone, each point must be used safely or passed over.
        ...[0.099, 0.1, 0.25, 0.39, 0.4, 0.9].map((share) => [
          Math.round(durationMs * share),
        ]),
      ];
      for (const points of pointSets) {
        const start = excerptStart(durationMs, points);
        expect(Number.isInteger(start)).toBe(true);
        expect(start).toBeGreaterThanOrEqual(durationMs * 0.1);
        expect(start + PROMO_LENGTH_MS).toBeLessThanOrEqual(durationMs * 0.4);
      }
      durationMs += 7 * MINUTE + 13_337;
    }
  });
});
