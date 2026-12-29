import { describe, expect, it } from "vitest";

import {
  bucketClips as clips,
  bumperClips as bumpers,
  EMPTY_BUCKETS as EMPTY,
} from "../../testing/channel-buckets.js";
import { HELD_PROMO } from "../../testing/playout-entries.js";
import type {
  BucketClip,
  ChannelBuckets,
  FilledBreak,
  GeneratedPromos,
} from "../contracts.js";
import { CLIPS_START, fillBreak, type FillBreakRequest } from "./fill-break.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const CHICAGO = "America/Chicago";
// Noon in Chicago, on a day clocks do not change.
const NOON = Date.parse("2027-01-05T18:00:00Z");
const NIGHT = { startMinute: 22 * 60, endMinute: 4 * 60 };

const FULL: ChannelBuckets = {
  commercials: clips("ad", 20),
  filler: clips("short", 10, 120),
  promos: clips("promo", 5, 15),
  bumpers: [...bumpers("out", 3, "out"), ...bumpers("in", 3, "in")],
  stationIds: clips("id", 3, 10),
};

const MID_SHOW = { offsetMs: 10 * MINUTE, targetMs: 3 * MINUTE };
const BETWEEN = { offsetMs: null, targetMs: 3 * MINUTE };

/** One break, mid-show at noon unless a test says otherwise. */
function fill(
  buckets: Partial<ChannelBuckets>,
  rest: Partial<FillBreakRequest> = {},
) {
  return fillBreak({
    planned: MID_SHOW,
    startsAt: NOON,
    timeZone: CHICAGO,
    channelSeed: 42,
    programSeriesKey: null,
    programShowKey: null,
    buckets: { ...EMPTY, ...buckets },
    generatedPromos: null,
    progress: CLIPS_START,
    longestBreakMinutes: 3,
    hardLimitMs: null,
    mayRepeatClips: false,
    previousProgramEndsAt: null,
    nextProgramMs: null,
    ...rest,
  });
}

/** Fills one break after another, each from the progress the last one left. */
function fillEach(
  buckets: Partial<ChannelBuckets>,
  requests: readonly Partial<FillBreakRequest>[],
): FilledBreak["clips"][] {
  let progress = CLIPS_START;
  return requests.map((request) => {
    const result = fill(buckets, { ...request, progress });
    progress = result.progress;
    return result.filled.clips;
  });
}

const repeat = (count: number, request: Partial<FillBreakRequest> = {}) =>
  Array.from({ length: count }, () => request);
/** The media chosen, which a held spot has none of. */
const idsOf = (chosen: FilledBreak["clips"]) =>
  chosen.flatMap((clip) => clip.mediaItemId ?? []);
const lengthOf = (chosen: FilledBreak["clips"]) =>
  chosen.reduce((total, clip) => total + clip.durationMs, 0);
/** The kinds in order, with a run of one kind named once. */
const kindsOf = (chosen: FilledBreak["clips"]) =>
  chosen
    .map((clip) => clip.kind)
    .filter((kind, index, kinds) => kind !== kinds[index - 1]);

describe("a break's order", () => {
  it("is bumper out, commercials, promo, bumper in inside a show", () => {
    const { clips: chosen, offsetMs } = fill(FULL).filled;

    expect(offsetMs).toBe(MID_SHOW.offsetMs);
    expect(kindsOf(chosen)).toEqual([
      "bumper",
      "commercial",
      "promo",
      "bumper",
    ]);
    expect(chosen[0]?.mediaItemId).toMatch(/^out/);
    expect(chosen.at(-1)?.mediaItemId).toMatch(/^in/);
  });

  it("is commercials, promo, station ID between shows", () => {
    const { clips: chosen } = fill(FULL, { planned: BETWEEN }).filled;

    expect(kindsOf(chosen)).toEqual(["commercial", "promo", "station_id"]);
  });

  it.each([
    ["commercials", ["bumper", "promo", "bumper"]],
    ["promos", ["bumper", "commercial", "bumper"]],
    ["bumpers", ["commercial", "promo"]],
  ] as const)("leaves out empty %s and keeps the rest", (bucket, kinds) => {
    const { clips: chosen } = fill({ ...FULL, [bucket]: [] }).filled;

    expect(kindsOf(chosen)).toEqual(kinds);
  });

  it("is empty with every bucket empty", () => {
    expect(fill({}).filled.clips).toEqual([]);
    expect(fill({}, { planned: BETWEEN }).filled.clips).toEqual([]);
  });
});

describe("a break's length", () => {
  it("lands within one clip of its target, bumpers and promo included", () => {
    for (const seconds of [15, 30, 45, 60]) {
      const commercials = clips("ad", 20, seconds);
      for (const chosen of fillEach({ ...FULL, commercials }, repeat(20))) {
        const missed = Math.abs(lengthOf(chosen) - MID_SHOW.targetMs);
        expect(missed).toBeLessThanOrEqual((seconds * SECOND) / 2);
      }
    }
  });

  it("never passes a hard limit, with bumpers and promo too", () => {
    for (let limit = 0; limit <= 200; limit += 1) {
      for (const planned of [MID_SHOW, BETWEEN]) {
        const { clips: chosen } = fill(FULL, {
          planned,
          hardLimitMs: limit * SECOND,
        }).filled;
        expect(lengthOf(chosen)).toBeLessThanOrEqual(limit * SECOND);
      }
    }
  });

  it("keeps the turn of a clip the hard limit left out", () => {
    const [first] = fillEach(FULL, repeat(1));
    const [none, after] = fillEach(FULL, [{ hardLimitMs: 0 }, {}]);

    expect(none).toEqual([]);
    expect(after).toEqual(first);
  });

  it("holds a clip too long for the break, and airs it first in one it fits", () => {
    const even = clips("ad", 10);
    const order = idsOf(
      fillEach({ commercials: even }, repeat(2)).flat(),
    ).slice(0, 10);
    // The second turn is the long clip's, so the first break passes it.
    const commercials = even.map((clip) =>
      clip.mediaItemId === order[1]
        ? { ...clip, durationMs: 22 * MINUTE }
        : clip,
    );
    const [short = [], long = []] = fillEach({ commercials }, [
      { planned: { offsetMs: 1, targetMs: MINUTE } },
      { planned: { offsetMs: 1, targetMs: 23 * MINUTE } },
    ]);

    // Seven ads of the same cycle are still to come when it airs.
    expect(idsOf(short)).toEqual([order[0], order[2]]);
    expect(idsOf(long)).toEqual([order[1], order[3], order[4]]);
  });
});

describe("a bucket's turns", () => {
  it("airs all ten clips before one repeats, across breaks and cycles", () => {
    // Six clips a break, so breaks straddle the end of most cycles.
    const breaks = fillEach({ commercials: clips("ad", 10) }, repeat(50));
    const aired = idsOf(breaks.flat());

    expect(aired).toHaveLength(300);
    for (let start = 0; start < aired.length; start += 10) {
      expect(new Set(aired.slice(start, start + 10)).size).toBe(10);
    }
    for (const chosen of breaks) {
      expect(new Set(idsOf(chosen)).size).toBe(chosen.length);
    }
  });

  it("give each of several long clips its airing before one repeats", () => {
    const commercials = [...clips("ad", 6), ...clips("long", 3, 240)];
    for (let channelSeed = 0; channelSeed < 15; channelSeed += 1) {
      // One break in ten is long enough for a long one.
      const breaks = fillEach(
        { commercials },
        repeat(200, { channelSeed }).map((request, index) => ({
          ...request,
          planned:
            index % 10 === 9
              ? { offsetMs: null, targetMs: 5 * MINUTE }
              : { offsetMs: 1, targetMs: 90 * SECOND },
        })),
      );
      const long = idsOf(breaks.flat()).filter((id) => id.startsWith("long"));

      expect(long.length).toBeGreaterThanOrEqual(18);
      for (let start = 0; start + 3 <= long.length; start += 3) {
        expect(new Set(long.slice(start, start + 3)).size).toBe(3);
      }
    }
  });

  it("never repeat a clip from the last break while another could air", () => {
    for (const [count, seconds, repeats] of [
      [4, 60, 0],
      [5, 60, 0],
      [10, 90, 0],
      [20, 180, 0],
      // Three of four ads air in each break, so two of them must repeat.
      [4, 90, 2],
    ] as const) {
      const breaks = fillEach(
        { commercials: clips("ad", count) },
        repeat(200, {
          planned: { offsetMs: 1, targetMs: seconds * SECOND },
        }),
      ).map(idsOf);
      for (const [index, chosen] of breaks.slice(1).entries()) {
        const again = chosen.filter((id) => breaks[index]?.includes(id));
        expect(chosen).toHaveLength(seconds / 30);
        expect(again).toHaveLength(repeats);
      }
    }
  });

  it("do not repeat a clip across a break that aired nothing", () => {
    const minute = { planned: { offsetMs: 1, targetMs: MINUTE } };
    for (let channelSeed = 0; channelSeed < 20; channelSeed += 1) {
      const breaks = fillEach({ commercials: clips("ad", 5) }, [
        ...repeat(2, { ...minute, channelSeed }),
        { ...minute, channelSeed, hardLimitMs: 0 },
        { ...minute, channelSeed },
      ]).map(idsOf);

      expect(breaks[2]).toEqual([]);
      expect(new Set([...(breaks[1] ?? []), ...(breaks[3] ?? [])]).size).toBe(
        4,
      );
    }
  });

  it("do not repeat a bumper for either way from the last break", () => {
    const breaks = fillEach(
      { bumpers: bumpers("either", 4, null) },
      repeat(40),
    ).map(idsOf);
    for (const [index, chosen] of breaks.slice(1).entries()) {
      expect(new Set([...chosen, ...(breaks[index] ?? [])]).size).toBe(4);
    }
  });

  it("never skip ahead to a shorter clip that would fit better", () => {
    const even = clips("ad", 10);
    const mixed = even.map((clip, index) =>
      index % 2 === 0 ? clip : { ...clip, durationMs: 2 * MINUTE },
    );
    const firstTen = (commercials: BucketClip[]) =>
      idsOf(fillEach({ commercials }, repeat(8)).flat()).slice(0, 10);

    expect(firstTen(mixed)).toEqual(firstTen(even));
  });

  it("end the break when a held clip is next and would overshoot", () => {
    const commercials = [...clips("ad", 6), ...clips("long", 2, 120)];
    for (let channelSeed = 0; channelSeed < 20; channelSeed += 1) {
      // A cycle of short breaks leaves both long clips held.
      const breaks = fillEach({ commercials }, [
        ...repeat(6, {
          channelSeed,
          planned: { offsetMs: 1, targetMs: 30 * SECOND },
        }),
        { channelSeed, planned: { offsetMs: 1, targetMs: 150 * SECOND } },
      ]);

      expect(idsOf(breaks.at(-1) ?? [])).toEqual([
        expect.stringMatching(/^long/),
      ]);
    }
  });

  it("ends a break short rather than air a clip in it twice", () => {
    const [chosen = []] = fillEach({ commercials: clips("ad", 3) }, repeat(1));

    expect(new Set(idsOf(chosen)).size).toBe(3);
    expect(chosen).toHaveLength(3);
  });

  it("does not air one clip twice in a break from two buckets", () => {
    const shared = clips("both", 1, 15);
    const { clips: chosen } = fill({
      commercials: [...shared, ...clips("ad", 5)],
      promos: shared,
    }).filled;

    expect(idsOf(chosen).filter((id) => id === "both-0")).toHaveLength(1);
  });

  it("gives the same clips for the same inputs and others for another seed", () => {
    expect(fill(FULL)).toEqual(fill(FULL));
    expect(fill(FULL, { channelSeed: 43 })).not.toEqual(fill(FULL));
  });

  it("airs ten going and ten coming-back bumpers once each before any repeats", () => {
    const breaks = fillEach(
      { bumpers: [...bumpers("out", 10, "out"), ...bumpers("in", 10, "in")] },
      repeat(10),
    );

    expect(new Set(breaks.map((chosen) => chosen[0]?.mediaItemId)).size).toBe(
      10,
    );
    expect(new Set(breaks.map((chosen) => chosen[1]?.mediaItemId)).size).toBe(
      10,
    );
  });

  it("airs a bumper for either way on both sides, never both in one break", () => {
    const either = bumpers("either", 2, null);
    for (const chosen of fillEach({ bumpers: either }, repeat(6))) {
      expect(new Set(idsOf(chosen)).size).toBe(2);
    }
    expect(idsOf(fill({ bumpers: either.slice(0, 1) }).filled.clips)).toEqual([
      "either-0",
    ]);
  });
});

describe("a clip in two buckets", () => {
  it("airs as often as other ads once its other bucket sits out", () => {
    const both = clips("both", 1, 60);
    for (let channelSeed = 1; channelSeed <= 5; channelSeed += 1) {
      const [first = [], ...rest] = fillEach(
        { commercials: [...clips("ad", 9), ...both], filler: both },
        [
          {
            channelSeed,
            planned: { offsetMs: null, targetMs: 10 * MINUTE },
          },
          ...repeat(300, {
            channelSeed,
            planned: { offsetMs: 1, targetMs: 90 * SECOND },
          }),
        ],
      );
      expect(first[0]).toMatchObject({ mediaItemId: "both-0", kind: "filler" });

      const aired = idsOf(rest.flat());
      const times = (id: string) => aired.filter((other) => other === id);
      // Waiting past a cycle's end costs a clip one airing now and then.
      expect(
        Math.abs(times("both-0").length - times("ad-0").length),
      ).toBeLessThanOrEqual(3);
    }
  });

  it("airs as often as other bumpers once no break comes back", () => {
    const either = bumpers("either", 3, null);
    for (let channelSeed = 1; channelSeed <= 3; channelSeed += 1) {
      const { progress: afterShow } = fill(
        { bumpers: either, commercials: clips("ad", 6) },
        { channelSeed },
      );
      let progress = afterShow;
      const aired: string[] = [];
      for (let index = 0; index < 90; index += 1) {
        const next = fill(
          { bumpers: either },
          {
            channelSeed,
            progress,
            planned: { offsetMs: null, targetMs: 0 },
          },
        );
        progress = next.progress;
        aired.push(...idsOf(next.filled.clips));
      }

      for (const { mediaItemId } of either) {
        const times = aired.filter((id) => id === mediaItemId).length;
        expect(Math.abs(times - 30)).toBeLessThanOrEqual(1);
      }
    }
  });

  it("does not open the next break from the other one", () => {
    const both = clips("both", 1);
    const planned = { offsetMs: null, targetMs: 30 * SECOND };
    for (let channelSeed = 0; channelSeed < 20; channelSeed += 1) {
      const buckets = { commercials: [...both, ...clips("ad", 2)] };
      const first = fill({ filler: both }, { channelSeed, planned });
      expect(idsOf(first.filled.clips)).toEqual(["both-0"]);

      const { progress } = first;
      const second = fill(buckets, { channelSeed, planned, progress });
      expect(idsOf(second.filled.clips)).not.toContain("both-0");
      // Its claim stands, so it is first once the last break is another.
      const third = fill(buckets, {
        channelSeed,
        planned,
        progress: second.progress,
      });
      const fourth = fill(buckets, {
        channelSeed,
        planned,
        progress: third.progress,
      });
      expect(idsOf([...third.filled.clips, ...fourth.filled.clips])).toContain(
        "both-0",
      );
    }
  });
});

describe("a hard limit", () => {
  const limited = (
    seconds: number,
    planned: FillBreakRequest["planned"] = BETWEEN,
  ) => ({
    planned: { ...planned, targetMs: seconds * SECOND },
    hardLimitMs: seconds * SECOND,
  });

  it("shorter than one ad leaves the break to the others", () => {
    const commercials = [...clips("ad", 6), ...clips("long", 1, 120)];
    for (let channelSeed = 0; channelSeed < 40; channelSeed += 1) {
      const breaks = fillEach({ commercials }, [
        ...repeat(2, {
          channelSeed,
          planned: { offsetMs: 1, targetMs: MINUTE },
        }),
        { channelSeed, ...limited(90) },
        { channelSeed, planned: { offsetMs: 1, targetMs: 4 * MINUTE } },
      ]);

      expect(lengthOf(breaks[2] ?? [])).toBe(90 * SECOND);
      expect(idsOf(breaks[2] ?? [])).not.toContain("long-0");
      // Held, so it opens the first break with room for it.
      expect(breaks[3]?.[0]?.mediaItemId).toBe("long-0");
    }
  });

  it("shorter than every ad leaves the break to filler", () => {
    const { clips: chosen } = fill(
      { commercials: clips("ad", 3, 120), filler: clips("short", 5) },
      { ...limited(100), hardLimitMs: 90 * SECOND },
    ).filled;

    expect(kindsOf(chosen)).toEqual(["filler"]);
    expect(lengthOf(chosen)).toBe(90 * SECOND);
  });

  it.each([
    ["promos", MID_SHOW],
    ["bumpers", MID_SHOW],
    ["stationIds", BETWEEN],
  ] as const)(
    "passes over %s too long for it, and keeps their turns",
    (bucket, planned) => {
      const mixed = [...clips("long", 2, 20), ...clips("short", 1, 10)];
      let passedOver = 0;
      for (let channelSeed = 0; channelSeed < 20; channelSeed += 1) {
        const set = mixed.map((clip) => ({
          ...clip,
          direction: "out" as const,
        }));
        const order = idsOf(
          fillEach(
            { [bucket]: set },
            repeat(3, { channelSeed, planned: { ...planned, targetMs: 0 } }),
          ).flat(),
        );
        const [short = [], ...rest] = fillEach({ [bucket]: set }, [
          { channelSeed, ...limited(15, planned) },
          ...repeat(2, { channelSeed, planned: { ...planned, targetMs: 0 } }),
        ]);

        expect(idsOf(short)).toEqual(["short-0"]);
        // Those passed over kept their turns, so they air next and in order.
        expect(idsOf(rest.flat())).toEqual(
          order.filter((id) => id !== "short-0"),
        );
        if (order[0] !== "short-0") passedOver += 1;
      }
      expect(passedOver).toBeGreaterThan(0);
    },
  );
});

/** Every rule that passes a clip over, and how a clip comes under it. */
type Rule = "in_break" | "last_break" | "past_target" | "past_limit" | "hours";
const RULES: readonly Rule[] = [
  "in_break",
  "last_break",
  "past_target",
  "past_limit",
  "hours",
];

/** A clip under `rules` in a break 120 s long with a hard limit of 80 s. */
function ruledClip(mediaItemId: string, rules: readonly Rule[]): BucketClip {
  const seconds = rules.includes("past_target")
    ? 300
    : rules.includes("past_limit")
      ? 100
      : rules.includes("in_break")
        ? 10
        : 30;
  return {
    mediaItemId,
    durationMs: seconds * SECOND,
    hours: rules.includes("hours") ? [NIGHT] : null,
  };
}

describe("two rules that pass clips over", () => {
  // The bucket filled, and the two that put its clips in the break first.
  const kinds = [
    ["commercials", "bumpers", "promos", MID_SHOW],
    ["filler", "promos", "stationIds", BETWEEN],
    ["promos", "bumpers", null, MID_SHOW],
  ] as const;
  const cases = kinds
    .flatMap(([bucket, ...rest]) =>
      RULES.flatMap((one, index) =>
        RULES.slice(index).map((other) => ({ bucket, rest, one, other })),
      ),
    )
    .filter(
      // A mid-show break places nothing but bumpers before the promo.
      ({ rest: [, secondSlot], one, other }) =>
        secondSlot !== null || one !== "in_break" || other !== "in_break",
    );

  it.each(cases)(
    "leave $bucket able to air the rest: $one, $other",
    ({ bucket, rest: [firstSlot, secondSlot, { offsetMs }], one, other }) => {
      // Two clips under a rule each, and one clip under both. A clip already in
      // the break fits it and is within its hours, so it is under no second rule.
      const ruled: [BucketClip, readonly Rule[]][] = [
        [ruledClip("one", [one]), [one]],
        [ruledClip("other", [other]), [other]],
      ];
      if (one !== "in_break") {
        ruled.push([ruledClip("two-rules", [one, other]), [one, other]]);
      }
      const under = (rule: Rule) =>
        ruled.filter(([, rules]) => rules.includes(rule)).map(([clip]) => clip);
      const [first, second] = under("in_break");
      const slots: Partial<ChannelBuckets> = {
        ...(first && { [firstSlot]: [{ ...first, direction: "out" }] }),
        ...(second && secondSlot && { [secondSlot]: [second] }),
      };
      const plain = clips("plain", 6);
      const set = [...plain, ...ruled.map(([clip]) => clip)].map((clip) => ({
        ...clip,
        direction: null,
      }));

      for (let channelSeed = 0; channelSeed < 20; channelSeed += 1) {
        const { filled, progress } = fill(
          { ...slots, [bucket]: set },
          {
            channelSeed,
            planned: { offsetMs, targetMs: 2 * MINUTE },
            hardLimitMs: 80 * SECOND,
            progress: {
              ...CLIPS_START,
              lastBreakMediaItemIds: under("last_break").map(
                (clip) => clip.mediaItemId,
              ),
            },
          },
        );
        const ids = idsOf(filled.clips);
        const slotted = [first, second].filter((clip) => clip !== undefined);
        const aired = ids.filter(
          (id) => !slotted.some((clip) => clip.mediaItemId === id),
        );
        expect(aired).toHaveLength(bucket === "promos" ? 1 : 2);
        expect(aired.every((id) => id.startsWith("plain"))).toBe(true);
        expect(new Set(ids).size).toBe(ids.length);

        // At night, with no limit, none has lost its place for good.
        const later: string[] = [];
        let from = progress;
        for (let index = 0; index < 2 * set.length; index += 1) {
          const next = fill(
            { [bucket]: set },
            {
              channelSeed,
              planned: { offsetMs, targetMs: 10 * MINUTE },
              startsAt: NOON + 11 * HOUR,
              progress: from,
            },
          );
          from = next.progress;
          later.push(...idsOf(next.filled.clips));
        }
        expect(new Set(later).size).toBe(set.length);
      }
    },
  );
});

describe("a clip's hours", () => {
  const nightAds = clips("night", 7, 30, [NIGHT]);
  const at = (iso: string) => ({ startsAt: Date.parse(iso) });

  it("allow 10 PM to 4 AM at 11 PM and 1 AM, and not at noon", () => {
    const aired = (iso: string) =>
      fill({ commercials: nightAds }, at(iso)).filled.clips.length;

    expect(aired("2027-01-06T05:00:00Z")).toBe(6);
    expect(aired("2027-01-06T07:00:00Z")).toBe(6);
    expect(aired("2027-01-05T18:00:00Z")).toBe(0);
  });

  it.each([
    // Clocks skip 2 AM on 2027-03-14 and repeat 1 AM on 2027-11-07.
    ["2027-03-14T08:59:00Z", "2027-03-14T09:00:00Z"],
    ["2027-11-07T09:59:00Z", "2027-11-07T10:00:00Z"],
  ])("follow the local clock on a day it changes", (before, after) => {
    const aired = (iso: string) =>
      fill({ commercials: nightAds }, at(iso)).filled.clips.length;

    expect(aired(before)).toBe(6);
    expect(aired(after)).toBe(0);
  });

  it("are met by any one of several windows", () => {
    const lunch = { startMinute: 12 * 60, endMinute: 13 * 60 };
    const commercials = clips("ad", 6, 30, [NIGHT, lunch]);

    expect(fill({ commercials }).filled.clips).toHaveLength(6);
  });

  it("never let night ads hold up the day's, and air them at night", () => {
    const commercials = [...clips("day", 3), ...nightAds];
    const target = { planned: { offsetMs: 1, targetMs: MINUTE } };
    const day = fillEach(
      { commercials },
      repeat(24, { ...target, startsAt: NOON }),
    );
    for (const chosen of day) {
      expect(chosen).toHaveLength(2);
      expect(idsOf(chosen).every((id) => id.startsWith("day"))).toBe(true);
    }

    const night = fillEach({ commercials }, [
      ...repeat(24, { ...target, startsAt: NOON }),
      ...repeat(10, { ...target, startsAt: NOON + 11 * HOUR }),
    ]).slice(24);
    expect(new Set(idsOf(night.flat())).size).toBe(10);
  });
});

describe("a clip that lost its turn", () => {
  it("waits for the next cycle, even once its hours come", () => {
    const night = clips("night", 1, 30, [NIGHT]);
    const commercials = [...clips("day", 9), ...night];
    const one = { planned: { offsetMs: 1, targetMs: 30 * SECOND } };
    const atNight = { ...one, startsAt: NOON + 11 * HOUR };
    const order = idsOf(fillEach({ commercials }, repeat(10, atNight)).flat());
    const turn = order.indexOf("night-0");
    // Seed 42 gives the night ad neither the first turn nor one near the end.
    expect(turn).toBeGreaterThan(0);
    expect(turn).toBeLessThan(8);

    const aired = idsOf(
      fillEach({ commercials }, [
        ...repeat(turn + 1, one),
        ...repeat(18 - turn, atNight),
      ]).flat(),
    );
    const day = order.filter((id) => id !== "night-0");
    expect(aired.slice(0, 9)).toEqual(day);
    expect(aired.slice(9)).toContain("night-0");
  });

  it("never lets one promo air twice running while another may", () => {
    const promos = [...clips("day", 2, 15), ...clips("night", 1, 15, [NIGHT])];
    const aired = idsOf(
      fillEach(
        { promos },
        repeat(40, { planned: { offsetMs: null, targetMs: 0 } }),
      ).flat(),
    );

    expect(aired).toHaveLength(40);
    expect(aired.some((id, index) => id === aired[index + 1])).toBe(false);
  });
});

describe("filler", () => {
  const LONG = { offsetMs: null, targetMs: 8 * MINUTE };

  it("never airs mid-show, however long the break or empty the commercials", () => {
    const planned = { offsetMs: 1, targetMs: 8 * MINUTE };
    for (const commercials of [FULL.commercials, []]) {
      const { clips: chosen } = fill(
        { ...FULL, commercials },
        { planned },
      ).filled;
      expect(kindsOf(chosen)).not.toContain("filler");
    }
  });

  it("airs while more than the longest break is left, then commercials", () => {
    const { commercials, filler } = FULL;
    const { clips: chosen } = fill(
      { commercials, filler },
      { planned: LONG },
    ).filled;

    // 8 and 6 and 4 minutes left take two-minute filler; 2 does not.
    expect(chosen.map((clip) => clip.kind)).toEqual([
      "filler",
      "filler",
      "filler",
      ...Array.from({ length: 4 }, () => "commercial"),
    ]);
  });

  it("stays out of a break no longer than the longest one", () => {
    const { commercials, filler } = FULL;
    const { clips: chosen } = fill(
      { commercials, filler },
      { planned: BETWEEN },
    ).filled;

    expect(kindsOf(chosen)).toEqual(["commercial"]);
  });

  it("fills any break with no commercial, or none allowed at that hour", () => {
    const { filler } = FULL;
    const planned = { offsetMs: null, targetMs: 2 * MINUTE };
    for (const commercials of [[], clips("night", 5, 30, [NIGHT])]) {
      const { clips: chosen } = fill(
        { commercials, filler },
        { planned },
      ).filled;
      expect(kindsOf(chosen)).toEqual(["filler"]);
    }
  });

  it("that overshoots stays out when commercials land closer", () => {
    const planned = { offsetMs: null, targetMs: 200 * SECOND };
    const filler = clips("cartoon", 1, 390);
    const commercials = clips("ad", 20);
    const { clips: chosen } = fill({ commercials, filler }, { planned }).filled;
    // The same ads as a mid-show break, where filler is never considered.
    expect(chosen).toEqual(
      fill({ commercials }, { planned: { ...planned, offsetMs: 1 } }).filled
        .clips,
    );
    expect(lengthOf(chosen)).toBe(210 * SECOND);

    // One ad would end 170 seconds short, so 190 over is still further.
    const oneAd = { commercials: clips("ad", 1) };
    expect(
      kindsOf(fill({ ...oneAd, filler }, { planned }).filled.clips),
    ).toEqual(["commercial"]);
    expect(
      kindsOf(
        fill({ ...oneAd, filler: clips("cartoon", 1, 300) }, { planned }).filled
          .clips,
      ),
    ).toEqual(["filler"]);
  });

  it("that overshoots airs when commercials would overshoot by more", () => {
    const planned = { offsetMs: null, targetMs: 200 * SECOND };
    // Seven ads would end 10 seconds over; the filler ends 5 over.
    const { clips: chosen } = fill(
      { commercials: clips("ad", 20), filler: clips("cartoon", 1, 205) },
      { planned },
    ).filled;

    expect(idsOf(chosen)).toEqual(["cartoon-0"]);
  });

  it("exactly as long as the time left airs, though commercials fit too", () => {
    const planned = { offsetMs: null, targetMs: 5 * MINUTE };
    const commercials = clips("ad", 20);
    // Ten ads would also end on the target, so only a longer filler stays out.
    for (const [seconds, kinds] of [
      [300, ["filler"]],
      [301, ["commercial"]],
    ] as const) {
      const { clips: chosen } = fill(
        { commercials, filler: clips("cartoon", 1, seconds) },
        { planned },
      ).filled;
      expect(kindsOf(chosen)).toEqual(kinds);
      expect(lengthOf(chosen)).toBe(planned.targetMs);
    }
  });

  it("that overshoots does not hold up shorter filler behind it", () => {
    const filler = [...clips("cartoon", 1, 390), ...clips("short", 5, 60)];
    const breaks = fillEach(
      { commercials: clips("ad", 20), filler },
      repeat(5, { planned: { offsetMs: null, targetMs: 200 * SECOND } }),
    );

    expect(
      new Set(idsOf(breaks.flat()).filter((id) => /^short/.test(id))).size,
    ).toBe(5);
    expect(idsOf(breaks.flat())).not.toContain("cartoon-0");
  });

  it("fills on once every commercial that fits has aired in the break", () => {
    const filler = clips("short", 20);
    for (const [commercials, kinds] of [
      [clips("ad", 1), ["filler", "commercial"]],
      [clips("ad", 1, 600), ["filler"]],
    ] as const) {
      const { clips: chosen } = fill(
        { commercials, filler },
        { planned: BETWEEN },
      ).filled;
      expect(kindsOf(chosen)).toEqual(kinds);
      expect(lengthOf(chosen)).toBe(BETWEEN.targetMs);

      const midShow = fill({ commercials, filler }).filled.clips;
      expect(kindsOf(midShow)).not.toContain("filler");
    }
  });

  it("tops up a break the next commercial is too long for", () => {
    const buckets = {
      commercials: clips("ad", 5, 120),
      filler: clips("short", 5, 30),
    };
    for (const hardLimitMs of [null, 180 * SECOND]) {
      const [first = [], second = []] = fillEach(
        buckets,
        repeat(2, { planned: BETWEEN, hardLimitMs }),
      );
      expect(first.map((clip) => clip.kind)).toEqual([
        "filler",
        "filler",
        "commercial",
      ]);
      expect(lengthOf(first)).toBe(BETWEEN.targetMs);

      // The commercial that did not fit kept its turn, so it is the next one.
      const midShow = fillEach(
        buckets,
        repeat(2, { planned: { offsetMs: 1, targetMs: 2 * MINUTE } }),
      ).flat();
      expect(
        idsOf([...first, ...second].filter(({ kind }) => kind !== "filler")),
      ).toEqual(idsOf(midShow));
    }
  });

  it("leaves no break more than half a clip short, whatever the ads", () => {
    const filler = clips("short", 60);
    const lengths = [15, 45, 60, 120, 240, 600];
    const commercials = clips("ad", 12).map((clip, index) => ({
      ...clip,
      durationMs: (lengths[index % lengths.length] ?? 0) * SECOND,
    }));
    const targets = [90, 180, 200, 330, 480];
    for (let channelSeed = 0; channelSeed < 40; channelSeed += 1) {
      const requests = repeat(30, { channelSeed }).map((request, index) => ({
        ...request,
        planned: {
          offsetMs: null,
          targetMs: (targets[index % targets.length] ?? 0) * SECOND,
        },
      }));
      const breaks = fillEach({ commercials, filler }, requests);
      for (const [index, { planned }] of requests.entries()) {
        const short = planned.targetMs - lengthOf(breaks[index] ?? []);
        expect(short).toBeLessThanOrEqual(15 * SECOND);
      }
    }
  });

  it("stops topping up when its next clip would not end the break closer", () => {
    const { clips: chosen } = fill(
      { commercials: clips("ad", 5, 120), filler: clips("short", 5, 45) },
      { planned: BETWEEN },
    ).filled;

    // 45 s leaves 15 s, and another would end 30 s past the target.
    expect(kindsOf(chosen)).toEqual(["filler", "commercial"]);
    expect(lengthOf(chosen)).toBe(165 * SECOND);
  });

  it("never skips ahead to a shorter clip that would fit better", () => {
    const even = [...clips("short", 8, 120), ...clips("cartoon", 3, 120)];
    const filler = even.map((clip) =>
      clip.mediaItemId.startsWith("cartoon")
        ? { ...clip, durationMs: 10 * MINUTE }
        : clip,
    );
    let stopped = 0;
    for (let channelSeed = 0; channelSeed < 100; channelSeed += 1) {
      const first = (bucket: BucketClip[], minutes: number) =>
        idsOf(
          fill(
            { filler: bucket },
            {
              channelSeed,
              planned: { offsetMs: null, targetMs: minutes * MINUTE },
            },
          ).filled.clips,
        );
      const order = first(even, 22);
      expect(order).toHaveLength(11);

      // Ten minutes would help an empty break of seven, so no turn is passed.
      const chosen = first(filler, 7);
      expect(chosen).toEqual(order.slice(0, chosen.length));
      if (order[chosen.length]?.startsWith("cartoon")) stopped += 1;
    }
    expect(stopped).toBeGreaterThan(0);
  });

  it("too long for the break leaves it to commercials", () => {
    const filler = clips("cartoon", 2, 22 * 60);
    const { clips: chosen } = fill(
      { ...FULL, filler, promos: [], stationIds: [] },
      { planned: LONG },
    ).filled;

    expect(kindsOf(chosen)).toEqual(["commercial"]);
    expect(lengthOf(chosen)).toBe(LONG.targetMs);
  });
});

describe("a channel with only short clips", () => {
  const { promos, stationIds } = FULL;
  const planned = { offsetMs: null, targetMs: 0 };

  it("airs one of each between shows", () => {
    const { clips: chosen } = fill(
      { promos, stationIds, bumpers: FULL.bumpers },
      { planned },
    ).filled;

    expect(chosen.map((clip) => clip.kind)).toEqual([
      "bumper",
      "promo",
      "station_id",
    ]);
  });

  it("never airs a coming-back bumper between shows", () => {
    const breaks = fillEach(
      { bumpers: [...bumpers("in", 9, "in"), ...bumpers("either", 1, null)] },
      repeat(10, { planned }),
    );
    expect(idsOf(breaks.flat())).toEqual(repeat(10).map(() => "either-0"));

    expect(
      fill({ bumpers: bumpers("in", 3, "in") }, { planned }).filled.clips,
    ).toEqual([]);
  });
});

describe("a held spot", () => {
  const twoShows: GeneratedPromos = {
    hours: null,
    promotableShowKeys: new Set(["office", "cheers"]),
  };
  const making: Partial<FillBreakRequest> = {
    programShowKey: "office",
    generatedPromos: twoShows,
  };
  const noPromos = { ...FULL, promos: [] };
  /** Breaks an hour apart, because a break's seed comes from its start. */
  const hourly = (count: number, request: Partial<FillBreakRequest> = {}) =>
    Array.from({ length: count }, (_, index) => ({
      ...making,
      startsAt: NOON + index * HOUR,
      ...request,
    }));
  const spotsIn = (chosen: FilledBreak["clips"]) =>
    chosen.filter(({ mediaItemId }) => mediaItemId === null);

  it.each([
    ["inside a show", MID_SHOW, ["bumper", "commercial", "promo", "bumper"]],
    ["between shows", BETWEEN, ["commercial", "promo", "station_id"]],
  ])("takes the promo's place %s, for 15 seconds", (_, planned, kinds) => {
    const { clips: chosen } = fill(noPromos, { ...making, planned }).filled;

    expect(kindsOf(chosen)).toEqual(kinds);
    expect(spotsIn(chosen)).toEqual([HELD_PROMO]);
    expect(HELD_PROMO.durationMs).toBe(15 * SECOND);
    // It counts toward the target, and is not added on top.
    expect(Math.abs(lengthOf(chosen) - planned.targetMs)).toBeLessThanOrEqual(
      15 * SECOND,
    );
  });

  it.each([
    ["the lineup's one show", "office", ["office"], 0],
    ["one of two shows", "office", ["office", "cheers"], 1],
    ["a show that is not promoted", "news", ["office"], 1],
    ["a lineup with none to promote", "office", [], 0],
    ["a show that is not known", null, ["office", "cheers"], 0],
  ])("in a break of %s", (_, programShowKey, shows, spots) => {
    const { clips: chosen } = fill(noPromos, {
      programShowKey,
      generatedPromos: { hours: null, promotableShowKeys: new Set(shows) },
    }).filled;

    expect(spotsIn(chosen)).toHaveLength(spots);
  });

  it("obeys its hours, by when the break starts", () => {
    const at = (startsAt: number) =>
      spotsIn(
        fill(noPromos, {
          ...making,
          generatedPromos: { ...twoShows, hours: [NIGHT] },
          startsAt,
        }).filled.clips,
      ).length;

    expect(at(NOON)).toBe(0);
    expect(at(NOON + 10 * HOUR - 1)).toBe(0);
    expect(at(NOON + 10 * HOUR)).toBe(1);
    expect(at(NOON + 16 * HOUR)).toBe(0);
  });

  it("obeys a hard limit, counting the bumpers before it", () => {
    for (let limit = 0; limit <= 60; limit += 1) {
      const { clips: chosen } = fill(noPromos, {
        ...making,
        hardLimitMs: limit * SECOND,
      }).filled;
      expect(lengthOf(chosen)).toBeLessThanOrEqual(limit * SECOND);
      expect(spotsIn(chosen)).toHaveLength(limit >= 25 ? 1 : 0);
    }
  });

  it("shares breaks with the owner's five, which each air before any repeats", () => {
    const breaks = fillEach(FULL, hourly(400));
    const spots = breaks.filter((chosen) => spotsIn(chosen).length > 0);
    const owners = breaks.flatMap((chosen) =>
      idsOf(chosen.filter(({ kind }) => kind === "promo")),
    );

    expect(spots.length).toBeGreaterThan(160);
    expect(spots.length).toBeLessThan(240);
    expect(spots.length + owners.length).toBe(400);
    for (let start = 0; start + 5 <= owners.length; start += 5) {
      expect(new Set(owners.slice(start, start + 5)).size).toBe(5);
    }
    // Spots take no turns: the owner's air as they would with none held.
    const alone = fillEach(FULL, repeat(owners.length));
    expect(owners).toEqual(
      alone.flatMap((chosen) =>
        idsOf(chosen.filter(({ kind }) => kind === "promo")),
      ),
    );
  });

  it("gives way to the owner's promo, and it to the spot, when one cannot air", () => {
    const promosAired = (
      buckets: Partial<ChannelBuckets>,
      request: Partial<FillBreakRequest> = {},
    ) =>
      fillEach(buckets, hourly(20, request)).map(
        (chosen) => chosen.filter(({ kind }) => kind === "promo").length,
      );
    const neverOpen: BucketClip["hours"] = [];
    const once = repeat(20).map(() => 1);

    expect(promosAired(FULL, { programShowKey: null })).toEqual(once);
    expect(
      promosAired({ ...FULL, promos: clips("promo", 5, 15, neverOpen) }),
    ).toEqual(once);
  });

  it("changes no other clip beyond the time it takes", () => {
    // A promo of the owner's, as long as a spot, in every break instead.
    const others = (buckets: Partial<ChannelBuckets>, isMaking: boolean) =>
      fillEach(
        buckets,
        hourly(60, isMaking ? {} : { generatedPromos: null }),
      ).map((chosen) => idsOf(chosen.filter(({ kind }) => kind !== "promo")));

    expect(others(noPromos, true)).toEqual(others(FULL, false));
  });

  it("moves no shuffle in a break with nothing else, which still was the last", () => {
    const before = fill(FULL).progress;
    const { filled, progress } = fill({}, { ...making, progress: before });

    expect(filled.clips).toEqual([HELD_PROMO]);
    expect(progress).toEqual({ ...before, lastBreakMediaItemIds: [] });
  });

  it.each([
    ["with commercials", { commercials: clips("ad", 40) }],
    ["alone", {}],
  ])(
    "airs instead of the owner's only promo in two breaks running, %s",
    (_, others) => {
      for (const channelSeed of [42, 43, 44]) {
        const breaks = fillEach(
          { ...others, promos: clips("promo", 1, 15) },
          hourly(400, { channelSeed, planned: BETWEEN }),
        );
        const isOwners = breaks.map((chosen) =>
          idsOf(chosen).includes("promo-0"),
        );

        expect(isOwners.filter((is, i) => is && isOwners[i - 1])).toEqual([]);
        // A half chance after every spot and none after itself is a third.
        const owners = isOwners.filter(Boolean).length;
        expect(owners).toBeGreaterThan(100);
        expect(owners).toBeLessThan(170);
        expect(breaks.flatMap(spotsIn)).toHaveLength(400 - owners);
      }
    },
  );

  it("lets the owner's only promo repeat where no spot could air", () => {
    const breaks = fillEach(
      { promos: clips("promo", 1, 15) },
      hourly(20, { programShowKey: null }),
    );

    expect(breaks.flatMap(idsOf)).toEqual(repeat(20).map(() => "promo-0"));
  });

  it("shares breaks about evenly with two of the owner's promos", () => {
    const breaks = fillEach(
      { ...FULL, promos: clips("promo", 2, 15) },
      hourly(400),
    );
    const spots = breaks.flatMap(spotsIn).length;

    expect(spots).toBeGreaterThan(160);
    expect(spots).toBeLessThan(240);
  });

  it("is held in the same breaks for the same inputs, and others for another seed", () => {
    const spots = (channelSeed: number) =>
      fillEach(FULL, hourly(50, { channelSeed })).map(
        (chosen) => spotsIn(chosen).length,
      );

    expect(spots(42)).toEqual(spots(42));
    expect(spots(43)).not.toEqual(spots(42));
  });

  it("is one at most in a break that repeats clips to its end", () => {
    const { clips: chosen } = fill(
      { commercials: clips("ad", 2) },
      {
        ...making,
        planned: { offsetMs: null, targetMs: 10 * MINUTE },
        mayRepeatClips: true,
      },
    ).filled;

    expect(spotsIn(chosen)).toHaveLength(1);
    expect(lengthOf(chosen)).toBeGreaterThanOrEqual(10 * MINUTE - 15 * SECOND);
  });
});

describe("a station ID", () => {
  const { stationIds } = FULL;
  /** Whether each break at these minutes past noon has one. */
  const taken = (minutes: readonly number[], timeZone = CHICAGO) =>
    minutes.map((minute, index) => {
      const previous = minutes[index - 1];
      const next = minutes[index + 1];
      return (
        fill(
          { stationIds },
          {
            planned: { offsetMs: null, targetMs: 0 },
            startsAt: NOON + minute * MINUTE,
            timeZone,
            previousProgramEndsAt:
              previous === undefined ? null : NOON + previous * MINUTE,
            nextProgramMs: next === undefined ? null : (next - minute) * MINUTE,
          },
        ).filled.clips.length === 1
      );
    });

  it("airs in the break nearest each hour and no other", () => {
    expect(taken([22, 52, 82, 112, 142])).toEqual([
      true, // The first program end known, so nothing is nearer noon.
      true,
      false,
      true,
      false,
    ]);
    expect(taken([2, 25, 50, 62, 85, 118])).toEqual([
      true,
      false,
      false,
      true,
      false,
      true,
    ]);
  });

  it("goes to the sooner of two equally near breaks", () => {
    // At half past, the hour ahead is the one that counts.
    expect(taken([30, 55, 65, 90])).toEqual([false, true, false, true]);
  });

  it("goes by the programming timezone's hours", () => {
    // Noon in Chicago is 11:30 PM in Kolkata, so the hour is at 30.
    expect(taken([2, 28, 58], "Asia/Kolkata")).toEqual([false, true, false]);
  });
});

describe("a break that may repeat clips", () => {
  const LONG = { offsetMs: null, targetMs: 20 * MINUTE };
  const repeating = (
    buckets: Partial<ChannelBuckets>,
    rest: Partial<FillBreakRequest> = {},
  ) => fill(buckets, { planned: LONG, mayRepeatClips: true, ...rest });

  it("airs every clip of both buckets before one repeats, never back to back", () => {
    const { clips: chosen } = repeating({
      commercials: clips("ad", 4),
      filler: clips("short", 2, 120),
      promos: clips("promo", 1, 15),
    }).filled;
    const ids = idsOf(chosen);

    expect(lengthOf(chosen)).toBeGreaterThan(19.5 * MINUTE);
    expect(new Set(ids.slice(0, 6)).size).toBe(6);
    expect(ids.filter((id) => id === "promo-0")).toHaveLength(1);
    for (const [index, id] of ids.entries()) {
      expect(id).not.toBe(ids[index + 1]);
    }
  });

  it("plays a channel's only clip once", () => {
    expect(
      idsOf(repeating({ commercials: clips("ad", 1) }).filled.clips),
    ).toEqual(["ad-0"]);
  });

  it("repeats two clips in turn", () => {
    const ids = idsOf(
      repeating({
        commercials: clips("ad", 1, 60),
        filler: clips("short", 1, 60),
      }).filled.clips,
    );

    expect(ids).toHaveLength(20);
    expect(new Set(ids.filter((_, index) => index % 2 === 0)).size).toBe(1);
  });

  it("never lets the same clip follow itself from another bucket", () => {
    const both = clips("both", 1, 60);
    const ids = idsOf(
      repeating({
        commercials: [...both, ...clips("ad", 1, 60)],
        filler: both,
        promos: both,
      }).filled.clips,
    );

    expect(ids.length).toBeGreaterThan(1);
    for (const [index, id] of ids.entries()) {
      expect(id).not.toBe(ids[index + 1]);
    }
  });

  it("reaches an unplayed clip behind one now too long before it repeats any", () => {
    for (const channelSeed of [1, 2, 3, 4, 5, 6]) {
      const ids = idsOf(
        repeating(
          { commercials: [...clips("long", 2, 700), ...clips("ad", 5)] },
          { channelSeed, hardLimitMs: 20 * MINUTE },
        ).filled.clips,
      );
      const firstRepeat = ids.findIndex((id, index) => ids.indexOf(id) < index);

      expect(
        new Set(ids.slice(0, firstRepeat).filter((id) => id.startsWith("ad")))
          .size,
      ).toBe(5);
    }
  });

  it("ends short instead when it may not repeat", () => {
    const { clips: chosen } = fill(
      { commercials: clips("ad", 4) },
      { planned: LONG },
    ).filled;

    expect(chosen).toHaveLength(4);
  });

  it("tells the next break every clip it aired", () => {
    const { filled, progress } = repeating({ commercials: clips("ad", 4) });

    expect(new Set(progress.lastBreakMediaItemIds)).toEqual(
      new Set(idsOf(filled.clips)),
    );
  });
});
