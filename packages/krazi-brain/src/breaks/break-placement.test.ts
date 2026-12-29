import { describe, expect, it } from "vitest";

import { DEFAULT_BREAK_SETTINGS } from "./default-break-settings.js";
import { type BreakPlacementRequest, placeBreaks } from "./break-placement.js";
import type { BreakPoint, BreakSettings, PlannedBreak } from "./contracts.js";

const MINUTE = 60_000;

const strong = (minutes: number): BreakPoint => ({
  offsetMs: minutes * MINUTE,
  evidence: "black_or_silence",
});
const chapter = (minutes: number): BreakPoint => ({
  offsetMs: minutes * MINUTE,
  evidence: "chapter_mark",
});
const owners = (minutes: number): BreakPoint => ({
  offsetMs: minutes * MINUTE,
  evidence: "owner",
});

interface Program {
  minutes?: number;
  isMovie?: boolean;
  adMinutes: number;
  points?: readonly BreakPoint[];
  settings?: Partial<BreakSettings>;
  nextMovieMinutes?: number;
  rest?: Partial<BreakPlacementRequest>;
}

function place({
  minutes = 22,
  isMovie = false,
  adMinutes,
  points = [],
  settings = {},
  nextMovieMinutes = 0,
  rest = {},
}: Program): PlannedBreak[] {
  return placeBreaks({
    program: { durationMs: minutes * MINUTE, isMovie },
    adTimeMs: adMinutes * MINUTE,
    breakPoints: points,
    settings: { ...DEFAULT_BREAK_SETTINGS, ...settings },
    nextMovieShareMs: nextMovieMinutes * MINUTE,
    isInReservation: false,
    hasCommercials: true,
    hasPromoBumperOrStationId: false,
    ...rest,
  });
}

// Each break as [minutes into the media, or "after"; minutes it aims for].
function breaksOf(program: Program): [number | "after", number][] {
  return place(program).map(({ offsetMs, targetMs }) => [
    offsetMs === null ? "after" : offsetMs / MINUTE,
    Number((targetMs / MINUTE).toFixed(2)),
  ]);
}

describe("placeBreaks", () => {
  it("splits 8 minutes into two breaks inside and one after", () => {
    // Even spacing over 22 minutes is 7:20 and 14:40.
    const points = [4, 7, 11, 15, 18].map(strong);

    expect(breaksOf({ adMinutes: 8, points })).toEqual([
      [7, 2.67],
      [15, 2.67],
      ["after", 2.67],
    ]);
  });

  it("adds a break only once the longest one is passed", () => {
    const points = [7, 11, 15].map(strong);

    expect(breaksOf({ adMinutes: 6, points })).toEqual([
      [11, 3],
      ["after", 3],
    ]);
    expect(breaksOf({ adMinutes: 6.1, points })).toHaveLength(3);
  });

  it("follows the owner's longest break", () => {
    const points = [7, 11, 15].map(strong);

    expect(
      breaksOf({ adMinutes: 8, points, settings: { longestBreakMinutes: 8 } }),
    ).toEqual([[11, 8]]);
  });

  it("never loses or adds a millisecond of ad time", () => {
    const targets = place({
      adMinutes: 0,
      points: [strong(7), strong(15)],
      rest: { adTimeMs: 500_000 },
    }).map(({ targetMs }) => targetMs);

    expect(targets).toHaveLength(3);
    expect(targets.every(Number.isInteger)).toBe(true);
    expect(targets.reduce((sum, target) => sum + target, 0)).toBe(500_000);
  });

  it("airs a single break inside the show when it has a point for it", () => {
    expect(breaksOf({ adMinutes: 2, points: [strong(18)] })).toEqual([[18, 2]]);
    expect(breaksOf({ adMinutes: 2 })).toEqual([["after", 2]]);
  });

  it("only ever uses the points it was given, whatever their order", () => {
    const points = [19, 3, 12, 5].map(strong);
    const inOrder = [3, 5, 12, 19].map(strong);

    for (let adMinutes = 1; adMinutes <= 30; adMinutes += 1) {
      const breaks = breaksOf({ adMinutes, points });
      expect(breaks).toEqual(breaksOf({ adMinutes, points: inOrder }));
      for (const [offset] of breaks) {
        expect(["after", 3, 5, 12, 19]).toContain(offset);
      }
    }
  });

  describe("keeping breaks apart", () => {
    it.each([
      { apart: 4, isMovie: false, inside: 1 },
      { apart: 5, isMovie: false, inside: 2 },
      { apart: 14, isMovie: true, inside: 1 },
      { apart: 15, isMovie: true, inside: 2 },
    ])(
      "puts $inside inside with points $apart minutes apart, movie: $isMovie",
      ({ apart, isMovie, inside }) => {
        const breaks = breaksOf({
          minutes: 40,
          isMovie,
          adMinutes: 9,
          points: [strong(12), strong(12 + apart)],
        });

        expect(breaks.filter(([offset]) => offset !== "after")).toHaveLength(
          inside,
        );
      },
    );

    it("passes over a nearer point rather than lose a break", () => {
      // 9 is the nearest to 7:20, but it leaves room for no second break: 5
      // and 13 are each 4 minutes from it.
      const points = [5, 9, 13].map(strong);

      expect(breaksOf({ adMinutes: 8, points })).toEqual([
        [5, 2.67],
        [13, 2.67],
        ["after", 2.67],
      ]);
    });
  });

  describe("choosing between near points", () => {
    it("takes black or silence over a slightly nearer chapter mark", () => {
      expect(
        breaksOf({ adMinutes: 2, points: [chapter(11), strong(11.5)] }),
      ).toEqual([[11.5, 2]]);
    });

    it("takes a chapter mark that is clearly nearer", () => {
      expect(
        breaksOf({ adMinutes: 2, points: [chapter(11), strong(14)] }),
      ).toEqual([[11, 2]]);
    });

    it("takes the owner's point over a slightly nearer found one", () => {
      const found = [strong(11), chapter(11)];
      for (const nearer of found) {
        expect(
          breaksOf({ adMinutes: 2, points: [nearer, owners(11.9)] }),
        ).toEqual([[11.9, 2]]);
      }
      expect(
        breaksOf({ adMinutes: 2, points: [strong(11), owners(12.1)] }),
      ).toEqual([[11, 2]]);
    });

    it("takes the nearer of two equally strong points", () => {
      expect(
        breaksOf({ adMinutes: 2, points: [strong(10), strong(11.5)] }),
      ).toEqual([[11.5, 2]]);
    });
  });

  describe("with too few points", () => {
    it("grows the breaks inside to cover the missing ones", () => {
      expect(breaksOf({ adMinutes: 8, points: [strong(11)] })).toEqual([
        [11, 5.33],
        ["after", 2.67],
      ]);
    });

    it("stops at twice the longest break and airs the rest after", () => {
      expect(breaksOf({ adMinutes: 14, points: [strong(11)] })).toEqual([
        [11, 6],
        ["after", 8],
      ]);
    });

    it("spaces evenly for the breaks that fit, not the ones wanted", () => {
      // 8 and 12 are too close to both be used, so the middle, 11, is the aim.
      expect(breaksOf({ adMinutes: 8, points: [8, 12].map(strong) })).toEqual([
        [12, 5.33],
        ["after", 2.67],
      ]);
    });
  });

  it("airs it all after with no point, or between shows only", () => {
    const points = [7, 15].map(strong);

    expect(breaksOf({ adMinutes: 8 })).toEqual([["after", 8]]);
    expect(
      breaksOf({
        adMinutes: 8,
        points,
        settings: { commercialsAir: "between_shows_only" },
      }),
    ).toEqual([["after", 8]]);
  });

  it("airs it all after when only filler can fill it", () => {
    const points = [7, 15].map(strong);

    expect(
      breaksOf({ adMinutes: 8, points, rest: { hasCommercials: false } }),
    ).toEqual([["after", 8]]);
  });

  describe("breaks that aim for no ad time", () => {
    const promos = { hasPromoBumperOrStationId: true };

    it("gives a channel with only promos one break after each show", () => {
      expect(
        breaksOf({
          adMinutes: 0,
          points: [strong(11)],
          rest: { ...promos, hasCommercials: false },
        }),
      ).toEqual([["after", 0]]);
    });

    it("keeps the break after when the only ads air inside", () => {
      expect(
        breaksOf({ adMinutes: 2, points: [strong(11)], rest: promos }),
      ).toEqual([
        [11, 2],
        ["after", 0],
      ]);
    });

    it("gives none when nothing could fill one", () => {
      expect(breaksOf({ adMinutes: 0, points: [strong(11)] })).toEqual([]);
      expect(
        breaksOf({ adMinutes: 0, rest: { hasCommercials: false } }),
      ).toEqual([]);
    });
  });

  it("gives a program inside a reservation no breaks", () => {
    expect(
      breaksOf({
        adMinutes: 8,
        points: [strong(11)],
        nextMovieMinutes: 2,
        rest: { isInReservation: true, hasPromoBumperOrStationId: true },
      }),
    ).toEqual([]);
  });

  describe("movies", () => {
    const movie = { minutes: 90, isMovie: true };
    const beforeAndAfter = { movieBreaks: "before_and_after_only" } as const;

    it("spreads breaks throughout", () => {
      // Even spacing for four inside is every 18 minutes.
      const points = [10, 19, 35, 45, 55, 71].map(strong);

      expect(breaksOf({ ...movie, adMinutes: 14, points })).toEqual([
        [19, 2.8],
        [35, 2.8],
        [55, 2.8],
        [71, 2.8],
        ["after", 2.8],
      ]);
    });

    it("airs what it has after it, up to 5 minutes, on before and after only", () => {
      const points = [30, 60].map(strong);
      const settings = beforeAndAfter;

      expect(breaksOf({ ...movie, adMinutes: 3, points, settings })).toEqual([
        ["after", 3],
      ]);
      expect(breaksOf({ ...movie, adMinutes: 7, points, settings })).toEqual([
        ["after", 5],
      ]);
    });

    it("leaves shows alone on before and after only", () => {
      expect(
        breaksOf({
          adMinutes: 2,
          points: [strong(11)],
          settings: beforeAndAfter,
        }),
      ).toEqual([[11, 2]]);
    });
  });

  describe("the next movie's share", () => {
    const points = [7, 15].map(strong);

    it("joins the break after", () => {
      expect(breaksOf({ adMinutes: 7.5, points, nextMovieMinutes: 2 })).toEqual(
        [
          [7, 2.5],
          [15, 2.5],
          ["after", 4.5],
        ],
      );
    });

    it("makes a break after when there was none", () => {
      expect(breaksOf({ adMinutes: 0, nextMovieMinutes: 2 })).toEqual([
        ["after", 2],
      ]);
    });

    it("caps the whole break at 5 minutes", () => {
      expect(breaksOf({ adMinutes: 4, nextMovieMinutes: 3 })).toEqual([
        ["after", 5],
      ]);
      expect(breaksOf({ adMinutes: 8, nextMovieMinutes: 1 })).toEqual([
        ["after", 5],
      ]);
    });
  });
});
