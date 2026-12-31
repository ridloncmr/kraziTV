import { describe, expect, it } from "vitest";

import { findRegenerationBoundary } from "../schedule/regeneration.js";
import {
  HELD_PROMO,
  playoutClip,
  playoutEntry,
  playoutPromo,
} from "../testing/playout-entries.js";
import {
  deriveChannelState,
  findAiringAt,
  findPlayoutItemAt,
} from "./channel-state.js";
import type {
  PlayoutClip,
  PlayoutCursor,
  PlayoutEntry,
  PlayoutItem,
  PlayoutMedia,
  ReservedTimeRange,
} from "./contracts.js";
import { selectFollowingPlayout } from "./following-playout.js";
import { buildPlayoutTimeline } from "./playout-item.js";

const SECOND_MS = 1000;
// 2026-10-16T20:00:00.000Z; every instant below is seconds after it.
const T0 = Date.parse("2026-10-16T20:00:00.000Z");
const at = (seconds: number) => T0 + seconds * SECOND_MS;

const SHOW_FACTS: Pick<
  PlayoutMedia,
  "sourceFacts" | "sourceHints" | "loudnessLufs"
> = {
  sourceFacts: {
    video: null,
    audio: { channels: 2, channelLayout: "stereo" },
  },
  sourceHints: { interlaced: null, shape: "16:9", playSafe: false },
  loudnessLufs: -27,
};

// A 600-second show with 15 to 45 seconds of clips in each of three breaks.
// The show's stored length ends in a millisecond no break point lands on.
const SHOW = playoutEntry("show", {
  startsAt: at(0),
  endsAt: at(690) + 1,
  durationMs: 600 * SECOND_MS + 1,
  breaks: [
    {
      offsetMs: 200 * SECOND_MS,
      clips: [
        playoutClip("out", "bumper", 5 * SECOND_MS),
        playoutClip("ad-1", "commercial", 25 * SECOND_MS),
      ],
    },
    {
      offsetMs: 400 * SECOND_MS,
      clips: [playoutClip("ad-2", "commercial", 15 * SECOND_MS)],
    },
    {
      offsetMs: null,
      clips: [
        playoutClip("ad-3", "commercial", 30 * SECOND_MS),
        playoutClip("id", "station_id", 15 * SECOND_MS),
      ],
    },
  ],
  media: { durationMs: 600 * SECOND_MS + 1, ...SHOW_FACTS },
});

// What the show airs: each item's media, start, end, and offset at its start.
const SHOW_ITEMS = [
  ["media-show", at(0), at(200), 0],
  ["media-out", at(200), at(205), 0],
  ["media-ad-1", at(205), at(230), 0],
  ["media-show", at(230), at(430), 200 * SECOND_MS],
  ["media-ad-2", at(430), at(445), 0],
  ["media-show", at(445), at(645) + 1, 400 * SECOND_MS],
  ["media-ad-3", at(645) + 1, at(675) + 1, 0],
  ["media-id", at(675) + 1, at(690) + 1, 0],
] as const;

// An ordinary entry airing directly after the show and its last break.
const NEXT = playoutEntry("next", {
  startsAt: SHOW.endsAt,
  endsAt: at(1000),
  media: { durationMs: at(1000) - SHOW.endsAt },
});

const inputs = (reservations: readonly ReservedTimeRange[] = []) => ({
  channelId: "channel_69",
  scheduleRevision: 7,
  reservations,
  anchorTime: at(0),
});

// Everything the entries air between two instants, the show's by default.
function timeline(
  entries: readonly PlayoutEntry[],
  reservations: readonly ReservedTimeRange[] = [],
  window = { start: at(0), end: SHOW.endsAt },
): PlayoutItem[] {
  return buildPlayoutTimeline({ ...inputs(reservations), window, entries });
}

// Reduces items to what SHOW_ITEMS states of each.
function shape(items: readonly PlayoutItem[]) {
  return items.map((item) =>
    item.type === "off_air"
      ? ["off_air", item.startsAt, item.endsAt]
      : [item.mediaItemId, item.startsAt, item.endsAt, item.startOffsetMs],
  );
}

function stateAt(
  evaluatedAt: number,
  entries: readonly PlayoutEntry[],
  reservations: readonly ReservedTimeRange[] = [],
) {
  return deriveChannelState({ ...inputs(reservations), evaluatedAt, entries });
}

function followingAfter(
  cursor: PlayoutCursor,
  count: number,
  entries: readonly PlayoutEntry[],
  reservations: readonly ReservedTimeRange[] = [],
) {
  return selectFollowingPlayout({
    ...inputs(reservations),
    cursor,
    count,
    entries,
  });
}

/** The item revalidation finds at an instant, by position and media. */
function itemAt(
  instant: number,
  entries: readonly PlayoutEntry[],
  reservations: readonly ReservedTimeRange[] = [],
) {
  return findPlayoutItemAt({ ...inputs(reservations), at: instant, entries });
}

const showCursor = (position: number): PlayoutCursor => ({
  kind: "program",
  scheduleEntryId: "show",
  position,
});

describe("an entry with breaks", () => {
  it("expands to its segments and clips, contiguous to the entry's end", () => {
    const items = timeline([SHOW]);

    expect(shape(items)).toEqual(SHOW_ITEMS);
    expect(items).toMatchObject(
      SHOW_ITEMS.map((_, position) => ({ scheduleEntryId: "show", position })),
    );
  });

  it("gives a segment the whole show's length", () => {
    expect(timeline([SHOW])[3]).toMatchObject({
      type: "program",
      title: "Title show",
      durationMs: 600 * SECOND_MS + 1,
      ...SHOW_FACTS,
    });
  });

  it("names a clip's own file and its show's facts, after the show too", () => {
    const [, bumper, , , , , , stationId] = timeline([SHOW]);

    expect(bumper).toMatchObject({
      type: "clip",
      clipKind: "bumper",
      title: "Title out",
      mediaPath: "/media/out.mkv",
      durationMs: 5 * SECOND_MS,
      sourceFacts: null,
      sourceHints: null,
      show: SHOW_FACTS,
    });
    expect(stationId).toMatchObject({
      type: "clip",
      clipKind: "station_id",
      // Between programs, a clip is matched to neither one's loudness.
      show: { ...SHOW_FACTS, loudnessLufs: null },
    });
  });

  it("airs whole before a break when it has only one after it", () => {
    const entry = playoutEntry("show", {
      startsAt: at(0),
      endsAt: at(110),
      durationMs: 100 * SECOND_MS,
      breaks: [
        {
          offsetMs: null,
          clips: [playoutClip("ad", "commercial", 10 * SECOND_MS)],
        },
      ],
    });

    expect(shape(timeline([entry]))).toEqual([
      ["media-show", at(0), at(100), 0],
      ["media-ad", at(100), at(110), 0],
    ]);
  });

  it("ends with a segment when no break follows it", () => {
    const entry = {
      ...SHOW,
      endsAt: at(645) + 1,
      breaks: SHOW.breaks.slice(0, 2),
    };

    expect(shape(timeline([entry]))).toEqual(SHOW_ITEMS.slice(0, 6));
  });

  it("lists only the items overlapping the window", () => {
    const window = { start: at(205), end: at(230) };

    expect(shape(timeline([SHOW], [], window))).toEqual([SHOW_ITEMS[2]]);
  });

  it.each(SHOW_ITEMS.map((item, position) => [position, item] as const))(
    "joins item %i at the offset its media has reached",
    (position, [mediaItemId, startsAt, endsAt, startOffsetMs]) => {
      const next = SHOW_ITEMS[position + 1];
      for (const instant of [startsAt, startsAt + 1234, endsAt - 1]) {
        expect(stateAt(instant, [SHOW, NEXT])).toMatchObject({
          kind: "current",
          currentItem: {
            mediaItemId,
            position,
            startsAt,
            endsAt,
            offsetMs: startOffsetMs + instant - startsAt,
          },
          nextItem: {
            mediaItemId: next?.[0] ?? NEXT.mediaItemId,
            startsAt: endsAt,
          },
        });
      }
    },
  );

  it("follows each position with the next item, into the next entry", () => {
    const expected = [
      ...SHOW_ITEMS,
      [NEXT.mediaItemId, NEXT.startsAt, NEXT.endsAt, 0],
    ];

    for (const position of SHOW_ITEMS.keys()) {
      const following = followingAfter(showCursor(position), 20, [SHOW, NEXT]);
      expect(following.status).toBe("selected");
      expect(shape(following.items)).toEqual(expected.slice(position + 1));
    }
  });

  it("follows its last clip with planned off-air time", () => {
    const reserved = { startsAt: at(900), endsAt: at(1200) };

    expect(
      shape(followingAfter(showCursor(7), 2, [SHOW], [reserved]).items),
    ).toEqual([["off_air", SHOW.endsAt, at(1200)]]);
  });

  it("reports a cursor stale at a position the entry does not have", () => {
    for (const [entry, position] of [
      [SHOW, 8],
      [{ ...SHOW, breaks: [] }, 1],
    ] as const) {
      expect(followingAfter(showCursor(position), 1, [entry, NEXT])).toEqual({
        channelId: "channel_69",
        scheduleRevision: 7,
        status: "stale_entry",
        items: [],
      });
    }
  });

  it("names the item airing at each instant for revalidation", () => {
    for (const [position, [mediaItemId, startsAt, endsAt]] of [
      ...SHOW_ITEMS.entries(),
    ]) {
      for (const instant of [startsAt, endsAt - 1]) {
        expect(itemAt(instant, [SHOW, NEXT])).toMatchObject({
          scheduleEntryId: "show",
          position,
          mediaItemId,
          startsAt,
          endsAt,
        });
      }
    }
    expect(itemAt(SHOW.endsAt, [SHOW, NEXT])).toMatchObject({
      scheduleEntryId: "next",
      position: 0,
    });
  });

  it("keeps the place and length of a clip whose file was purged", () => {
    const [first, second, last] = SHOW.breaks;
    const purged = {
      ...SHOW,
      breaks: [
        {
          offsetMs: first?.offsetMs ?? null,
          clips: [
            {
              mediaItemId: null,
              kind: "bumper",
              durationMs: 5 * SECOND_MS,
              promo: null,
            } as const,
            ...(first?.clips.slice(1) ?? []),
          ],
        },
        ...(second && last ? [second, last] : []),
      ],
    };

    expect(shape(timeline([purged]))).toEqual([
      SHOW_ITEMS[0],
      [null, at(200), at(205), 0],
      ...SHOW_ITEMS.slice(2),
    ]);
    expect(timeline([purged])[1]).toMatchObject({
      type: "clip",
      clipKind: "bumper",
      title: "Clip",
      mediaPath: null,
    });
  });

  it.each([
    ["the program airs", 100, null],
    ["the first clip of a break airs", 201, 230],
    ["the last clip of a break airs", 229, 230],
    ["the program is back", 231, null],
    ["a later break airs", 431, 445],
    ["the break after the program airs", 650, null],
  ])(
    "names the show, when it returns, and what follows it while %s",
    (_case, second, returnsAt) => {
      expect(stateAt(at(second), [SHOW, NEXT])).toMatchObject({
        program: {
          title: SHOW.title,
          startsAt: SHOW.startsAt,
          endsAt: SHOW.endsAt,
          returnsAt: returnsAt === null ? null : at(returnsAt),
        },
        nextProgram: { type: "program", scheduleEntryId: NEXT.id },
      });
    },
  );

  describe("cut by a reservation", () => {
    // A special starting 10 seconds into the first commercial.
    const reservations = [{ startsAt: at(215), endsAt: at(700) }];
    const special = playoutEntry("special", {
      startsAt: at(215),
      endsAt: at(700),
    });
    const entries = [SHOW, special];

    it("ends the clip it falls in and drops the rest", () => {
      expect(shape(timeline(entries, reservations))).toEqual([
        SHOW_ITEMS[0],
        SHOW_ITEMS[1],
        ["media-ad-1", at(205), at(215), 0],
        ["media-special", at(215), at(700), 0],
      ]);
      expect(stateAt(at(214), entries, reservations)).toMatchObject({
        currentItem: { position: 2, endsAt: at(215) },
        nextItem: { scheduleEntryId: "special" },
        // The cut dropped the segment the show would have come back with.
        program: { title: SHOW.title, endsAt: at(215), returnsAt: null },
        nextProgram: { scheduleEntryId: "special" },
      });
    });

    it("continues from the cut clip, and from no item past it", () => {
      expect(
        shape(followingAfter(showCursor(2), 1, entries, reservations).items),
      ).toEqual([["media-special", at(215), at(700), 0]]);
      expect(
        followingAfter(showCursor(3), 1, entries, reservations).status,
      ).toBe("stale_entry");
    });

    it("leaves no empty item when it falls exactly where one ends", () => {
      const atItemEnd = [{ startsAt: at(205), endsAt: at(700) }];

      expect(
        shape(timeline([SHOW], atItemEnd, { start: at(0), end: at(205) })),
      ).toEqual(SHOW_ITEMS.slice(0, 2));
      expect(followingAfter(showCursor(2), 1, [SHOW], atItemEnd).status).toBe(
        "stale_entry",
      );
    });
  });

  describe("when the catalog changes while it airs", () => {
    it.each<[string, Partial<PlayoutMedia>]>([
      ["is marked missing", { status: "missing" }],
      ["fails a probe", { status: "probe_failed", durationMs: null }],
      ["loses its audio fact", { hasAudio: null }],
      ["is found shorter than a later segment's start", { durationMs: 1000 }],
      ["is found longer", { durationMs: 900 * SECOND_MS }],
    ])("keeps every item when its show %s", (_case, media) => {
      const changed = { ...SHOW, media: { ...SHOW.media, ...media } };

      expect(timeline([changed])).toEqual(timeline([SHOW]));
      for (let instant = at(0); instant < SHOW.endsAt; instant += SECOND_MS) {
        expect(stateAt(instant, [changed, NEXT])).toEqual(
          stateAt(instant, [SHOW, NEXT]),
        );
      }
      expect(followingAfter(showCursor(0), 20, [changed, NEXT])).toEqual(
        followingAfter(showCursor(0), 20, [SHOW, NEXT]),
      );
    });

    it("keeps every item when a clip's media is not playable", () => {
      const changed = {
        ...SHOW,
        breaks: SHOW.breaks.map((each) => ({
          ...each,
          clips: each.clips.map((clip) => ({
            ...clip,
            ...("media" in clip && {
              media: {
                ...clip.media,
                status: "missing" as const,
                durationMs: 1,
                hasAudio: null,
              },
            }),
          })),
        })),
      };

      expect(timeline([changed])).toEqual(timeline([SHOW]));
      expect(stateAt(at(220), [changed])).toEqual(stateAt(at(220), [SHOW]));
    });
  });

  it("holds its airtime to its end, where regeneration starts during a break", () => {
    const airing = findAiringAt({ ...inputs(), at: at(210), entries: [SHOW] });

    expect(airing).toEqual({
      kind: "program",
      scheduleEntryId: "show",
      startsAt: at(0),
      endsAt: SHOW.endsAt,
    });
    expect(findRegenerationBoundary(airing, at(210))).toBe(SHOW.endsAt);
  });
});

describe("a promo in a break", () => {
  const EXCERPT_START_MS = 300 * SECOND_MS;
  const LATER = at(7200);

  // The show with a promo in its first break, between its two clips.
  function showWith(promo: PlayoutClip): PlayoutEntry {
    const [first, ...rest] = SHOW.breaks;
    const [bumper, ad] = first?.clips ?? [];
    if (first === undefined || bumper === undefined || ad === undefined) {
      throw new Error("The show's first break has two clips");
    }
    return {
      ...SHOW,
      endsAt: SHOW.endsAt + 15 * SECOND_MS,
      breaks: [{ ...first, clips: [bumper, promo, ad] }, ...rest],
    };
  }

  // Everything the show with this promo airs.
  function itemsWith(promo: PlayoutClip): PlayoutItem[] {
    const entry = showWith(promo);
    return timeline([entry], [], { start: at(0), end: entry.endsAt });
  }

  // The promo's own item.
  const promoItem = (promo: PlayoutClip) => itemsWith(promo)[2];

  const filled = playoutPromo("office", { startsAt: LATER });

  it("airs its excerpt of the advertised file, and names the show", () => {
    expect(promoItem(filled)).toMatchObject({
      type: "clip",
      clipKind: "promo",
      scheduleEntryId: "show",
      position: 2,
      mediaItemId: "media-office",
      mediaPath: "/media/office.mkv",
      title: "Show office",
      startsAt: at(205),
      endsAt: at(220),
      startOffsetMs: EXCERPT_START_MS,
      durationMs: EXCERPT_START_MS + 15 * SECOND_MS,
      show: SHOW_FACTS,
      promo: {
        showName: "Show office",
        airing: { startsAt: LATER, isNext: false },
      },
    });
  });

  it.each([
    ["filled", filled, ["media-office", EXCERPT_START_MS]],
    ["held", HELD_PROMO, [null, 0]],
  ] as const)(
    "moves nothing but what follows it, by 15 seconds, when %s",
    (_case, promo, [mediaItemId, startOffsetMs]) => {
      expect(shape(itemsWith(promo))).toEqual([
        ...SHOW_ITEMS.slice(0, 2),
        [mediaItemId, at(205), at(220), startOffsetMs],
        ...SHOW_ITEMS.slice(2).map(([id, startsAt, endsAt, offsetMs]) => [
          id,
          startsAt + 15 * SECOND_MS,
          endsAt + 15 * SECOND_MS,
          offsetMs,
        ]),
      ]);
    },
  );

  it("claims no time once its airing has moved or gone, and changes nothing else", () => {
    const moved = playoutPromo("office", {
      startsAt: LATER,
      isStillScheduled: false,
    });

    expect(promoItem(moved)).toEqual({
      ...promoItem(filled),
      promo: { showName: "Show office", airing: null },
    });
  });

  it("claims no time when none was chosen", () => {
    const timeless = playoutPromo("office", { startsAt: null });

    expect(promoItem(timeless)).toMatchObject({
      promo: { showName: "Show office", airing: null },
    });
  });

  it.each([
    [-1, false],
    [0, true],
    [1, false],
  ])(
    "is next when its airing starts %i ms from its entry's end: %s",
    (fromEndMs, isNext) => {
      const startsAt = SHOW.endsAt + 15 * SECOND_MS + fromEndMs;

      expect(promoItem(playoutPromo("office", { startsAt }))).toMatchObject({
        promo: { airing: { startsAt, isNext } },
      });
    },
  );

  it("is next when a cut ends its entry as the airing starts", () => {
    const entry = showWith(playoutPromo("office", { startsAt: at(500) }));
    const cut = [{ startsAt: at(500), endsAt: at(900) }];

    expect(
      timeline([entry], cut, { start: at(0), end: at(500) })[2],
    ).toMatchObject({
      promo: { airing: { startsAt: at(500), isNext: true } },
    });
  });

  it("is joined as far past its excerpt's start as it has aired", () => {
    expect(stateAt(at(211), [showWith(filled)])).toMatchObject({
      kind: "current",
      currentItem: {
        mediaItemId: "media-office",
        position: 2,
        offsetMs: EXCERPT_START_MS + 6 * SECOND_MS,
      },
      nextItem: { mediaItemId: "media-ad-1", startsAt: at(220) },
    });
  });

  it("holds its place with no file while nothing fills it", () => {
    expect(promoItem(HELD_PROMO)).toMatchObject({
      type: "clip",
      clipKind: "promo",
      mediaItemId: null,
      mediaPath: null,
      durationMs: 15 * SECOND_MS,
      promo: null,
    });
    expect(stateAt(at(211), [showWith(HELD_PROMO)])).toMatchObject({
      kind: "current",
      currentItem: { position: 2, offsetMs: 6 * SECOND_MS },
      nextItem: { mediaItemId: "media-ad-1" },
    });
  });

  it("keeps its item when its file is gone or found shorter than its excerpt", () => {
    for (const media of [
      { status: "missing" as const },
      { status: "probe_failed" as const, durationMs: null },
      { durationMs: 1000 },
    ]) {
      const changed = playoutPromo("office", { startsAt: LATER, media });

      expect(itemsWith(changed)).toEqual(itemsWith(filled));
      expect(stateAt(at(219), [showWith(changed)])).toEqual(
        stateAt(at(219), [showWith(filled)]),
      );
    }
  });

  it("says nothing of a promo for a clip from the owner's bucket", () => {
    const owners = playoutClip("own", "promo", 15 * SECOND_MS);

    expect(promoItem(owners)).toMatchObject({
      clipKind: "promo",
      mediaItemId: "media-own",
      startOffsetMs: 0,
      promo: null,
    });
  });
});

describe("an entry with no breaks", () => {
  it("is media_unavailable while its media is missing", () => {
    const missing = playoutEntry("show", {
      startsAt: at(0),
      endsAt: at(600),
      media: { status: "missing" },
    });

    expect(stateAt(at(10), [missing, NEXT])).toMatchObject({
      kind: "no_current",
      reason: "media_unavailable",
      scheduleEntryId: "show",
    });
    expect(timeline([missing])).toEqual([]);
  });

  it("is still the item airing for revalidation while its media is missing", () => {
    for (const media of [
      { status: "missing" as const },
      { status: "probe_failed" as const, durationMs: null },
    ]) {
      const entry = playoutEntry("show", {
        startsAt: at(0),
        endsAt: at(600),
        media,
      });

      expect(itemAt(at(10), [entry, NEXT])).toMatchObject({
        scheduleEntryId: "show",
        position: 0,
        startsAt: at(0),
        endsAt: at(600),
        startOffsetMs: 0,
      });
    }
  });
});
