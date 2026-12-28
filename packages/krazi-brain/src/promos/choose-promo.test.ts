import { describe, expect, it } from "vitest";

import { choosePromo } from "./choose-promo.js";
import type { PromoCandidate, PromoFile } from "./contracts.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SPOT_AT = Date.parse("2027-01-05T18:00:00Z");

const SPOT = {
  startsAt: SPOT_AT,
  showKey: "own-show",
  sequenceNumber: 12,
  breakIndex: 1,
};

/** A half-hour file that is a show of its own unless a test says otherwise. */
function file(id: string, rest: Partial<PromoFile> = {}): PromoFile {
  return {
    mediaItemId: id,
    durationMs: 30 * MINUTE,
    isPlayable: true,
    hasPicture: true,
    showKey: id,
    showName: `Show ${id}`,
    assignmentId: `assignment-${id}`,
    breakPointOffsetsMs: [],
    ...rest,
  };
}

/** A first episode airing this long after the spot unless a test says otherwise. */
function airing(
  id: string,
  aheadMs: number,
  rest: Partial<PromoCandidate> = {},
): PromoCandidate {
  return {
    ...file(id),
    startsAt: SPOT_AT + aheadMs,
    airingClass: "first_episode",
    mayBePromoted: true,
    ...rest,
  };
}

/** What a spot advertises when only these airings and files are there. */
function choose(
  candidates: readonly PromoCandidate[],
  rest: Partial<Parameters<typeof choosePromo>[0]> = {},
) {
  return choosePromo({
    spot: SPOT,
    channelSeed: 42,
    candidates,
    previousShowKeys: [],
    lineup: [],
    ...rest,
  });
}

/** The file chosen, or undefined when nothing is. */
const chosenFrom = (...request: Parameters<typeof choose>) =>
  choose(...request)?.mediaItemId;

describe("which airing a promo advertises", () => {
  const episode = airing("episode", HOUR);
  const movie = airing("movie", 2 * HOUR, { airingClass: "movie" });
  const special = airing("special", 3 * HOUR, {
    airingClass: "reservation_start",
  });

  it("takes a Special before a movie, and a movie before an episode", () => {
    expect(chosenFrom([episode, movie, special])).toBe("special");
    expect(chosenFrom([episode, movie])).toBe("movie");
    expect(chosenFrom([episode])).toBe("episode");
  });

  it("takes the soonest in a class, in whatever order they come", () => {
    const later = airing("later", 5 * HOUR);
    expect(chosenFrom([later, episode])).toBe("episode");
    expect(chosenFrom([episode, later])).toBe("episode");
  });

  it("never takes an episode in the middle of a turn", () => {
    const middle = airing("middle", HOUR, { airingClass: "later_episode" });
    expect(choose([middle])).toBeNull();
  });

  it.each([
    ["29 minutes", 29 * MINUTE, undefined],
    ["30 minutes", 30 * MINUTE, "show"],
    ["2 days", 48 * HOUR, "show"],
    ["2 days and a minute", 48 * HOUR + MINUTE, undefined],
  ])("judges an airing %s ahead", (_, aheadMs, expected) => {
    expect(chosenFrom([airing("show", aheadMs)])).toBe(expected);
  });

  it("never takes a show the owner keeps out, except as a Special", () => {
    const keptOut = { mayBePromoted: false };
    expect(
      choose([
        { ...episode, ...keptOut },
        { ...movie, ...keptOut },
      ]),
    ).toBeNull();
    expect(chosenFrom([{ ...special, ...keptOut }])).toBe("special");
  });

  it("names the airing, its show, and the excerpt", () => {
    const office = airing("s01e01", 2 * HOUR, {
      showKey: "series:2316",
      showName: "The Office",
      assignmentId: "office",
      breakPointOffsetsMs: [8 * MINUTE],
    });
    expect(choose([office])).toEqual({
      mediaItemId: "s01e01",
      startsAt: SPOT_AT + 2 * HOUR,
      showKey: "series:2316",
      showName: "The Office",
      assignmentId: "office",
      excerptStartMs: 8 * MINUTE + 1000,
    });
  });
});

describe("the shows a promo leaves out", () => {
  const airings = ["a", "b", "c", "d", "e"].map((id, index) =>
    airing(id, (index + 1) * HOUR),
  );

  it("never advertises the show its break belongs to", () => {
    const own = airing("own", HOUR, {
      showKey: "own-show",
      airingClass: "reservation_start",
    });
    expect(chosenFrom([own, airing("other", 2 * HOUR)])).toBe("other");
    expect(choose([own], { lineup: [own] })).toBeNull();
  });

  it("leaves out the last three shows promoted, and no more", () => {
    expect(chosenFrom(airings, { previousShowKeys: ["a", "b", "c"] })).toBe(
      "d",
    );
    expect(
      chosenFrom(airings, { previousShowKeys: ["a", "b", "c", "d"] }),
    ).toBe("a");
  });

  it("passes over a better class to avoid a show just promoted", () => {
    const movie = airing("movie", HOUR, { airingClass: "movie" });
    const request = { previousShowKeys: ["movie"] };
    expect(chosenFrom([movie, ...airings], request)).toBe("a");
  });

  it("takes them again when nothing else is left", () => {
    const middle = airing("middle", HOUR, { airingClass: "later_episode" });
    expect(
      choose([...airings.slice(0, 3), middle], {
        previousShowKeys: ["c", "a", "b"],
        lineup: [file("lineup")],
      }),
    ).toMatchObject({ mediaItemId: "a", startsAt: SPOT_AT + HOUR });
  });
});

describe("a promo with no time", () => {
  const series = Array.from({ length: 50 }, (_, index) =>
    file(`episode-${index}`, { showKey: "series" }),
  );
  const lineup = [...series, file("movie-1"), file("movie-2")];

  /** What each of many spots takes from the lineup. */
  const overSpots = (files: readonly PromoFile[]) =>
    Array.from({ length: 300 }, (_, sequenceNumber) =>
      choose([], { spot: { ...SPOT, sequenceNumber }, lineup: files }),
    );

  it("shows a file of another show in the lineup", () => {
    const own = file("own", { showKey: "own-show" });
    expect(choose([], { lineup: [own, file("other")] })).toEqual({
      mediaItemId: "other",
      startsAt: null,
      showKey: "other",
      showName: "Show other",
      assignmentId: "assignment-other",
      excerptStartMs: 7.5 * MINUTE,
    });
  });

  it("is not used while an airing can be advertised", () => {
    expect(chosenFrom([airing("airing", HOUR)], { lineup })).toBe("airing");
  });

  it("gives each show an even chance, however many files it has", () => {
    const shows = overSpots(lineup).map((choice) => choice?.showKey);
    for (const show of ["series", "movie-1", "movie-2"]) {
      const count = shows.filter((key) => key === show).length;
      expect(count).toBeGreaterThan(70);
      expect(count).toBeLessThan(130);
    }
  });

  it("does not always show the same file of a series", () => {
    const files = overSpots(series).map((choice) => choice?.mediaItemId);
    expect(new Set(files).size).toBeGreaterThan(40);
  });

  it("depends on the channel, the entry, and the break", () => {
    const base = overSpots(series);
    const vary = (rest: { channelSeed?: number; breakIndex?: number }) =>
      base.map((_, sequenceNumber) =>
        choose([], {
          lineup: series,
          channelSeed: rest.channelSeed ?? 42,
          spot: {
            ...SPOT,
            sequenceNumber,
            breakIndex: rest.breakIndex ?? SPOT.breakIndex,
          },
        }),
      );
    expect(vary({})).toEqual(base);
    expect(vary({ channelSeed: 43 })).not.toEqual(base);
    expect(vary({ breakIndex: 2 })).not.toEqual(base);
  });

  it("does not depend on the order the lineup comes in", () => {
    expect(overSpots(lineup.toReversed())).toEqual(overSpots(lineup));
  });

  it("names the same assignment for a file in two, in either order", () => {
    const inBoth = [
      file("shared", { assignmentId: "a" }),
      file("shared", { assignmentId: "b" }),
    ];
    for (const files of [inBoth, inBoth.toReversed()]) {
      expect(choose([], { lineup: files })?.assignmentId).toBe("a");
    }
  });
});

describe("files a promo cannot show", () => {
  it.each([
    ["with no picture", { hasPicture: false }, true],
    ["that is not playable", { isPlayable: false }, true],
    ["shorter than 2 minutes", { durationMs: 2 * MINUTE - 1 }, true],
    ["of 2 minutes", { durationMs: 2 * MINUTE }, false],
  ])("judges a file %s", (_, facts, isSkipped) => {
    const fromAiring = choose([airing("show", HOUR, facts)]);
    const fromLineup = choose([], { lineup: [file("show", facts)] });
    expect(fromAiring === null).toBe(isSkipped);
    expect(fromLineup === null).toBe(isSkipped);
  });

  it("leaves the spot with no choice when there is nothing at all", () => {
    expect(choose([])).toBeNull();
  });
});
