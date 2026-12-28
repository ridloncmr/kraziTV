import { describe, expect, it } from "vitest";

import type { Silence } from "../contracts.js";
import { rankSilences } from "./rank-silences.js";

const MINUTE_MS = 60_000;

// A silence given by its start, length, and deep part.
const silence = (startMs: number, lengthMs = 500, deepMs = 0): Silence => ({
  startMs,
  endMs: startMs + lengthMs,
  deepMs,
});

describe("rankSilences", () => {
  it("puts the deepest first, then the longest", () => {
    const shallowLong = silence(5 * MINUTE_MS, 4_000, 100);
    const deepShort = silence(6 * MINUTE_MS, 900, 800);
    const deepLong = silence(7 * MINUTE_MS, 1_000, 800);
    const silences = [shallowLong, deepShort, deepLong];

    expect(
      rankSilences(silences, { durationMs: 22 * MINUTE_MS, isMovie: false }),
    ).toEqual([deepLong, deepShort, shallowLong]);
    expect(silences).toEqual([shallowLong, deepShort, deepLong]);
  });

  it.each([
    { name: "3 minutes of a show", isMovie: false, edgeMs: 3 * MINUTE_MS },
    { name: "15 minutes of a movie", isMovie: true, edgeMs: 15 * MINUTE_MS },
  ])(
    "drops silences inside the first and last $name",
    ({ isMovie, edgeMs }) => {
      const durationMs = 90 * MINUTE_MS;
      const endEdgeMs = durationMs - edgeMs;
      const reachingOut = silence(edgeMs - 499);
      const reachingIn = silence(endEdgeMs - 1);

      expect(
        rankSilences(
          [silence(edgeMs - 500), reachingOut, reachingIn, silence(endEdgeMs)],
          { durationMs, isMovie },
        ),
      ).toEqual([reachingOut, reachingIn]);
    },
  );

  it("keeps nothing from a file shorter than both ignored ends", () => {
    expect(
      rankSilences([silence(2.5 * MINUTE_MS)], {
        durationMs: 5 * MINUTE_MS,
        isMovie: false,
      }),
    ).toEqual([]);
  });
});
