import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { estimateTimeLeft } from "./estimate-time-left.js";

const MINUTE = 60_000;
const show = { durationMs: 20 * MINUTE, isMovie: false };
const movie = { durationMs: 100 * MINUTE, isMovie: true };
/** Finished checks of one kind, each taking so many seconds a minute of media. */
const finished = (file: typeof show, count: number, secondsPerMinute: number) =>
  Array.from({ length: count }, () => ({
    ...file,
    tookMs: (file.durationMs / MINUTE) * secondsPerMinute * 1_000,
  }));

describe("estimateTimeLeft", () => {
  it("says nothing before ten files have finished", () => {
    expect(estimateTimeLeft([show], finished(show, 9, 1), 1)).toBeNull();
    expect(estimateTimeLeft([show], finished(show, 10, 1), 1)).toBe(20_000);
  });

  it("goes by each kind's own rate, shared by the files checked at once", () => {
    const recent = [...finished(show, 10, 1), ...finished(movie, 10, 3)];

    // Four shows of 20 s and two movies of 300 s, two at once.
    expect(
      estimateTimeLeft([show, show, show, show, movie, movie], recent, 2),
    ).toBe(((4 * 20 + 2 * 300) * 1_000) / 2);
  });

  it("goes by the shows while no movie has finished", () => {
    expect(estimateTimeLeft([movie], finished(show, 10, 2), 1)).toBe(200_000);
  });

  it("goes by the latest hundred files only", () => {
    const newestFirst = [...finished(show, 100, 1), ...finished(show, 500, 9)];

    expect(estimateTimeLeft([show], newestFirst, 1)).toBe(20_000);
  });

  it("takes at least as long as the longest file left, which only one place can check", () => {
    const recent = [...finished(show, 10, 1), ...finished(movie, 10, 3)];
    const airing = [movie];
    const everything = [movie, show, show, show, show, show];

    expect(estimateTimeLeft(airing, recent, 4)).toBe(300_000);
    expect(estimateTimeLeft(everything, recent, 4)).toBe(300_000);
  });

  it("goes by the time a file takes, not its length, to find the longest", () => {
    const longShow = { durationMs: 120 * MINUTE, isMovie: false };
    const recent = [...finished(show, 10, 1), ...finished(movie, 10, 3)];

    expect(estimateTimeLeft([longShow, movie], recent, 2)).toBe(300_000);
  });

  it("shares many files among the places, however long one of them is", () => {
    const recent = [...finished(show, 10, 1), ...finished(movie, 10, 3)];
    const shows = Array.from({ length: 100 }, () => show);

    expect(estimateTimeLeft([movie, ...shows], recent, 4)).toBe(575_000);
  });

  it("never falls as more files are counted in", () => {
    const recent = [...finished(show, 10, 1), ...finished(movie, 10, 3)];
    const left = [show, movie, show, show, movie, ...Array(20).fill(show)];

    const estimates = left.map(
      (_, index) => estimateTimeLeft(left.slice(0, index + 1), recent, 4) ?? 0,
    );

    expect(estimates).toEqual(estimates.toSorted((a, b) => a - b));
  });

  it("does not share the last file among places it cannot fill", () => {
    expect(estimateTimeLeft([show], finished(show, 10, 1), 6)).toBe(20_000);
  });

  it("is nothing once no file is left", () => {
    expect(estimateTimeLeft([], finished(show, 10, 1), 6)).toBe(0);
  });

  it("is within 25% of what the recorded run took from its halfway mark", () => {
    const { files } = JSON.parse(
      readFileSync(
        new URL(
          "../../../../../scripts/break-accuracy/recorded-run.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { files: (typeof show & { tookMs: number })[] };
    const half = files.length / 2;
    const left = files.slice(half);
    const took = left.reduce((sum, { tookMs }) => sum + tookMs, 0);

    const estimate = estimateTimeLeft(
      left,
      files.slice(0, half).toReversed(),
      1,
    );

    expect((estimate ?? 0) / took).toBeGreaterThan(0.75);
    expect((estimate ?? 0) / took).toBeLessThan(1.25);
  });
});
