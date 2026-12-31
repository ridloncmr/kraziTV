// BRAND-014: which bumpers a program's breaks air, and the cycle they share.
import { describe, expect, it } from "vitest";

import { hash32 } from "../../schedule/seeded-hash.js";
import {
  bucketClips,
  bumperClips,
  EMPTY_BUCKETS,
} from "../../testing/channel-buckets.js";
import type { BumperClip, ClipProgress } from "../contracts.js";
import { bumpersFor, MOST_BREAKS_HELD_BACK } from "./bumpers-for.js";
import { CLIPS_START, fillBreak } from "./fill-break.js";

const MINUTE = 60_000;
const NOON = Date.parse("2027-01-05T18:00:00Z");

const GOING = bumperClips("going", 1, "out");
const OWNERS = bumperClips("owner", 3, "in");
const GENERAL = bumperClips("general", 1, "in", { seriesKey: null });
/** The coming-back bumper made for one series, named `own-<key>-0`. */
const own = (key: string) =>
  bumperClips(`own-${key}`, 1, "in", { seriesKey: key });

/** The names of the coming-back bumpers that can serve a program's breaks. */
const serving = (bumpers: readonly BumperClip[], key: string | null) =>
  bumpersFor(bumpers, "in", key).clips.map(({ mediaItemId }) => mediaItemId);

/** One break of a program: inside it, or the one after it. */
interface Visit {
  key: string | null;
  isMidShow?: boolean;
}

/**
 * Fills one break after another. Names the coming-back bumper of each, how
 * often the program's cycle had held it back before it, and every bumper aired.
 */
function comeBacks(
  bumpers: readonly BumperClip[],
  visits: readonly Visit[],
  from: ClipProgress = CLIPS_START,
) {
  // One set of buckets for them all, as a run of generation has: the shuffle
  // keeps the orders it has sorted while it is given the same clips. One ad
  // fills a break, since these are about bumpers.
  const buckets = {
    ...EMPTY_BUCKETS,
    commercials: bucketClips("ad", 20, 120),
    bumpers,
  };
  let progress = from;
  const aired = visits.map(({ key, isMidShow = true }) => {
    const { cycleKey } = bumpersFor(bumpers, "in", key);
    const before = progress.shuffles[cycleKey]?.timesHeldBack ?? {};
    const result = fillBreak({
      planned: {
        offsetMs: isMidShow ? 10 * MINUTE : null,
        targetMs: 2 * MINUTE,
      },
      startsAt: NOON,
      timeZone: "UTC",
      channelSeed: 42,
      programSeriesKey: key,
      programShowKey: null,
      buckets,
      generatedPromos: null,
      progress,
      longestBreakMinutes: 3,
      hardLimitMs: null,
      mayRepeatClips: false,
      previousProgramEndsAt: null,
      nextProgramMs: null,
    });
    ({ progress } = result);
    const last = result.filled.clips.at(-1);
    const id = isMidShow ? (last?.mediaItemId ?? undefined) : undefined;
    const both = result.filled.clips
      .filter(({ kind }) => kind === "bumper")
      .map(({ mediaItemId }) => mediaItemId);
    return {
      key,
      id,
      heldBack: id === undefined ? 0 : (before[id] ?? 0),
      both,
    };
  });
  return { aired: aired.filter(({ id }) => id !== undefined), progress };
}

/**
 * Programs of `keys` in a drawn order, each with one to three breaks inside.
 * The one after it airs ads alone, so no bumper is in the break before the next
 * program's first; without it, two shows' bumpers can meet.
 */
const programsOf = (
  keys: readonly (string | null)[],
  count: number,
  hasBreakAfter = true,
): Visit[] =>
  Array.from({ length: count }, (_, index) => {
    const key = keys[hash32(`program:${index}`) % keys.length] ?? null;
    const inside = 1 + (hash32(`breaks:${index}`) % 3);
    return [
      ...Array.from({ length: inside }, () => ({ key })),
      ...(hasBreakAfter ? [{ key, isMidShow: false }] : []),
    ];
  }).flat();

describe("the bumpers that can serve a program", () => {
  const all = [...GOING, ...OWNERS, ...own("a"), ...own("b"), ...GENERAL];
  const owners = OWNERS.map(({ mediaItemId }) => mediaItemId);

  it("are its series' own and the owner's, never another's or the general one", () => {
    expect(serving(all, "a")).toEqual([...owners, "own-a-0"]);
    expect(serving(all, "b")).toEqual([...owners, "own-b-0"]);
  });

  it("are the general one and the owner's for no series, or one with none of its own", () => {
    expect(serving(all, null)).toEqual([...owners, "general-0"]);
    expect(serving(all, "c")).toEqual([...owners, "general-0"]);
  });

  it("are the general one in a direction its own does not face", () => {
    const general = bumperClips("general-out", 1, "out", { seriesKey: null });

    expect(bumpersFor([...own("a"), ...general], "out", "a").clips).toEqual(
      general,
    );
  });

  it("are one list for each side and show, whose sorted orders the shuffle keeps", () => {
    const bumpers = [...GOING, ...OWNERS, ...own("a"), ...own("b")];
    const clips = (direction: "out" | "in", key: string | null) =>
      bumpersFor(bumpers, direction, key).clips;

    expect(clips("in", "a")).toBe(clips("in", "a"));
    expect(clips("in", "a")).not.toEqual(clips("in", "b"));
    expect(clips("in", null)).not.toEqual(clips("out", null));
  });

  it("going to a break serve every show when made for none", () => {
    for (const key of ["a", "b", null]) {
      expect(bumpersFor(all, "out", key).clips).toEqual(GOING);
    }
  });
});

describe("a series' cycle", () => {
  const keys = Array.from({ length: 50 }, (_, index) => `s${index}`);
  const fifty = [...GOING, ...OWNERS, ...keys.flatMap(own), ...GENERAL];
  const visits = programsOf([...keys, "none-of-its-own", null], 800);

  // This holds because every program here has a break of ads after it, so no
  // other show's bumper is ever in the break before. The tests below have none.
  it("airs its own and the owner's three once before any repeats, for fifty series", () => {
    const { aired } = comeBacks(fifty, visits);

    for (const key of keys) {
      const ids = aired
        .filter((visit) => visit.key === key)
        .map(({ id }) => id);
      expect(ids.length).toBeGreaterThan(12);
      for (let start = 0; start + 4 <= ids.length; start += 4) {
        expect(ids.slice(start, start + 4).sort()).toEqual(
          ["owner-0", "owner-1", "owner-2", `own-${key}-0`].sort(),
        );
      }
    }
  });

  it("continues for every series from the progress another run left", () => {
    const whole = comeBacks(fifty, visits);
    const first = comeBacks(fifty, visits.slice(0, 1001));
    const rest = comeBacks(fifty, visits.slice(1001), first.progress);

    expect([...first.aired, ...rest.aired]).toEqual(whole.aired);
    expect(rest.progress).toEqual(whole.progress);
    expect(Object.keys(whole.progress.shuffles)).toHaveLength(
      keys.length + ["bumper:in", "bumper:out", "commercial"].length,
    );
  });

  it("gives the same clips for the same inputs", () => {
    expect(comeBacks(fifty, visits)).toEqual(comeBacks(fifty, visits));
  });

  it("leaves a show with no bumper of its own as if no other had one", () => {
    const plain = [...GOING, ...OWNERS];
    const others = programsOf(["c", null], 200);

    expect(comeBacks([...plain, ...own("a")], others)).toEqual(
      comeBacks(plain, others),
    );
  });

  describe("with no break after a program", () => {
    const bumpers = [...OWNERS.slice(0, 1), ...own("a"), ...own("g")];
    const idsAfter = (from: readonly BumperClip[], keys: string) =>
      comeBacks(
        from,
        [...keys].map((key) => ({ key })),
      ).aired.map(({ id }) => id);

    it("holds a bumper another show's break just aired, then airs it first", () => {
      // Alone, each show's cycle starts with the owner's.
      expect(idsAfter(bumpers, "a")).toEqual(["owner-0"]);
      expect(idsAfter(bumpers, "g")).toEqual(["owner-0"]);
      expect(idsAfter(bumpers, "agg")).toEqual([
        "owner-0",
        "own-g-0",
        "owner-0",
      ]);
    });

    it.each([
      ["with a bumper of its own", bumpers, "g", "own-g-0"],
      [
        "with none of its own",
        [...OWNERS.slice(0, 1), ...own("a"), ...GENERAL],
        "c",
        "general-0",
      ],
    ])(
      "airs it in a show %s once it was held back so many times",
      (_, from, show, other) => {
        // The show's turn mostly comes just after "a" aired the owner's.
        const cycle = MOST_BREAKS_HELD_BACK + 1;
        const aired = idsAfter(from, `aa${show}`.repeat(4 * cycle)).filter(
          (__, index) => index % 3 === 2,
        );
        const owners = [...aired.keys()].filter(
          (index) => aired[index] === "owner-0",
        );

        expect(aired.filter((id) => id === other)).toHaveLength(
          aired.length - owners.length,
        );
        expect(owners.length).toBeGreaterThanOrEqual(3);
        for (const [turn, index] of owners.entries()) {
          expect(index - (owners[turn - 1] ?? -1)).toBeLessThanOrEqual(
            cycle + 1,
          );
        }
      },
    );

    it.each(["in", null] as const)(
      "hardly ever repeats the last break's, for bumpers facing %s",
      (direction) => {
        const six = keys.slice(0, 6);
        const { aired } = comeBacks(
          [...bumperClips("owner", 3, direction), ...six.flatMap(own)],
          programsOf(six, 600, false),
        );
        const repeats = aired.filter(({ both }, index) =>
          both.some((id) => aired[index - 1]?.both.includes(id)),
        );

        expect(aired.every(({ both }) => both.length > 0)).toBe(true);
        expect(repeats.length).toBeLessThan(aired.length * 0.02);
      },
    );
  });
});
