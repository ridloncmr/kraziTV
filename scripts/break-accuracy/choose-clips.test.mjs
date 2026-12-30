import { describe, expect, it } from "vitest";

import { foundPoints, spreadInstants, usableMarks } from "./choose-clips.mjs";

const MINUTE = 60_000;
const show = { isMovie: false, durationMs: 45 * MINUTE };
const fade = (instantMs) => ({ instantMs, blackMs: 900, silenceMs: 1_200 });

describe("foundPoints", () => {
  it("keeps only trusted points with no chapter mark near them", () => {
    const candidates = [
      fade(10 * MINUTE),
      { ...fade(20 * MINUTE), blackMs: 200 },
      fade(30 * MINUTE),
    ];
    const marksMs = [0, 10 * MINUTE + 2_000];

    expect(foundPoints({ ...show, marksMs, candidates })).toEqual([
      30 * MINUTE,
    ]);
  });

  it("leaves out a point near an evenly spaced mark, which is no evidence", () => {
    const marksMs = [0, 10, 20, 30, 40].map((minute) => minute * MINUTE);
    const candidates = [fade(20 * MINUTE + 1_000), fade(25 * MINUTE)];

    expect(foundPoints({ ...show, marksMs, candidates })).toEqual([
      25 * MINUTE,
    ]);
  });
});

describe("usableMarks", () => {
  it("leaves out the ends of a movie", () => {
    const movie = { isMovie: true, durationMs: 100 * MINUTE };
    const marksMs = [0, 10, 21, 47, 90].map((minute) => minute * MINUTE);

    expect(usableMarks({ ...movie, marksMs })).toEqual([
      21 * MINUTE,
      47 * MINUTE,
    ]);
  });
});

describe("spreadInstants", () => {
  it("takes one instant from every file before a second from any", () => {
    const files = [
      { path: "/tv/a.mkv", show: "a", isMovie: false, marksMs: [] },
      { path: "/tv/b.mkv", show: "b", isMovie: false, marksMs: [5] },
    ];
    const chosen = spreadInstants(files, () => [1, 2, 3], "1");

    expect(chosen).toHaveLength(6);
    expect(
      chosen
        .slice(0, 2)
        .map(({ file, hasMarks }) => [file, hasMarks])
        .sort(),
    ).toEqual([
      ["/tv/a.mkv", false],
      ["/tv/b.mkv", true],
    ]);
  });
});
