import { describe, expect, it, vi } from "vitest";

import { scheduleMedia } from "../testing/schedule-media.js";
import {
  type GeneratedScheduleEntry,
  type GenerationResult,
  NO_PROGRESS,
  type PlaybackProgress,
  type ScheduleMedia,
  type ScheduleSource,
  type TurnSize,
} from "./contracts.js";
import { generateScheduleEntries } from "./generate-schedule-entries.js";
import { SCHEDULE_HORIZON_MS } from "./schedule-policy.js";

// 2026-01-01T00:00:00.000Z as a UTC millisecond schedule anchor.
const STARTS_AT = 1_767_225_600_000;
const HOUR_MS = 60 * 60 * 1000;

// Ordered progress whose last selection was `lastMediaItemId` at `lastPosition`.
function afterSelecting(
  lastMediaItemId: string,
  lastPosition: number,
): PlaybackProgress {
  return { ...NO_PROGRESS, lastMediaItemId, lastPosition };
}

// Random progress whose next pick consumes `nextSelectionIndex`.
function atSelectionIndex(nextSelectionIndex: number): PlaybackProgress {
  return { ...NO_PROGRESS, nextSelectionIndex };
}

function chronological(members: ScheduleMedia[]): ScheduleSource {
  return {
    kind: "collection",
    programmingBlockId: "block-1",
    mediaCollectionId: "collection-1",
    playbackMode: "chronological",
    members,
  };
}

function random(
  members: ScheduleMedia[],
  mediaCollectionId = "collection-1",
): ScheduleSource {
  return {
    kind: "collection",
    programmingBlockId: "block-1",
    mediaCollectionId,
    playbackMode: "random",
    members,
  };
}

function singleItem(media: ScheduleMedia): ScheduleSource {
  return { kind: "media_item", programmingBlockId: "block-1", media };
}

interface GenerateOverrides {
  progress?: PlaybackProgress;
  startsAt?: number;
  through?: number;
  nextSequenceNumber?: number;
  maxEntries?: number;
  turn?: TurnSize;
  hardEnd?: number;
}

function generate(
  source: ScheduleSource,
  overrides: GenerateOverrides = {},
): GenerationResult {
  return generateScheduleEntries({
    channelSeed: 0x5d4886b3,
    source,
    progress: NO_PROGRESS,
    startsAt: STARTS_AT,
    through: STARTS_AT + HOUR_MS,
    nextSequenceNumber: 0,
    maxEntries: 500,
    ...overrides,
  });
}

/** Narrows a result to `generated`, failing the test with its reason otherwise. */
function generated(result: GenerationResult) {
  if (result.kind !== "generated") {
    throw new Error(`expected generated, got unschedulable: ${result.reason}`);
  }
  return result;
}

function mediaIds(entries: GeneratedScheduleEntry[]): string[] {
  return entries.map((entry) => entry.mediaItemId);
}

describe("generateScheduleEntries: members programming passes over", () => {
  // Six one-minute members, those named passed over.
  function sixMembers(...passedOver: string[]) {
    return ["a", "b", "c", "d", "e", "f"].map((id) =>
      scheduleMedia(id, { isPassedOver: passedOver.includes(id) }),
    );
  }

  it.each(["chronological", "random"] as const)(
    "never airs one in %s order",
    (playbackMode) => {
      const result = generated(
        generate({
          ...chronological(sixMembers("b", "e")),
          playbackMode,
        } as ScheduleSource),
      );

      expect(new Set(mediaIds(result.entries))).toEqual(
        new Set(["a", "c", "d", "f"]),
      );
    },
  );

  it("goes on with the next member when the last to air and others before it are passed over", () => {
    const result = generated(
      generate(chronological(sixMembers("b", "c", "d")), {
        progress: afterSelecting("d", 3),
        maxEntries: 3,
      }),
    );

    expect(mediaIds(result.entries)).toEqual(["e", "f", "a"]);
  });
});

describe("generateScheduleEntries: chronological collections", () => {
  it("follows membership order, not title or path order", () => {
    const members = [
      scheduleMedia("c", { title: "Zebra" }),
      scheduleMedia("a", { title: "Apple" }),
      scheduleMedia("b", { title: "Mango" }),
    ];

    const result = generated(
      generate(chronological(members), { through: STARTS_AT + 3 * 60_000 }),
    );

    expect(mediaIds(result.entries)).toEqual(["c", "a", "b"]);
  });

  it("records the collection, mode, and position each entry consumed", () => {
    const members = [scheduleMedia("a"), scheduleMedia("b")];

    const result = generated(
      generate(chronological(members), { through: STARTS_AT + 2 * 60_000 }),
    );

    expect(result.entries[1]).toEqual({
      mediaItemId: "b",
      title: "Title b",
      startsAt: STARTS_AT + 60_000,
      endsAt: STARTS_AT + 120_000,
      durationMs: 60_000,
      sequenceNumber: 1,
      programmingBlockId: "block-1",
      mediaCollectionId: "collection-1",
      playbackMode: "chronological",
      playbackIndex: 1,
    });
  });

  it("wraps around to the first member and advances progress modulo the count", () => {
    const members = [
      scheduleMedia("a"),
      scheduleMedia("b"),
      scheduleMedia("c"),
    ];

    const result = generated(
      generate(chronological(members), {
        progress: afterSelecting("b", 1),
        through: STARTS_AT + 4 * 60_000,
      }),
    );

    expect(mediaIds(result.entries)).toEqual(["c", "a", "b", "c"]);
    expect(result.entries.map((entry) => entry.playbackIndex)).toEqual([
      2, 0, 1, 2,
    ]);
    expect(result.progress).toEqual(afterSelecting("c", 2));
  });

  it("resumes after the last selection when the order is unchanged", () => {
    const members = [
      scheduleMedia("a"),
      scheduleMedia("b"),
      scheduleMedia("c"),
    ];

    const result = generated(
      generate(chronological(members), {
        progress: afterSelecting("a", 0),
        through: STARTS_AT + 60_000,
      }),
    );

    expect(result.entries[0]).toMatchObject({
      mediaItemId: "b",
      playbackIndex: 1,
    });
  });

  it("resumes after the last selection when a member is inserted before it", () => {
    // "b" was selected at position 1; an insert moved it to position 2.
    const members = ["new", "a", "b", "c"].map((id) => scheduleMedia(id));

    const result = generated(
      generate(chronological(members), {
        progress: afterSelecting("b", 1),
        through: STARTS_AT + 60_000,
      }),
    );

    expect(result.entries[0]).toMatchObject({
      mediaItemId: "c",
      playbackIndex: 3,
    });
  });

  it("resumes after the last selection in a reordered collection, not at its old position", () => {
    // "a" was selected at position 0; position alone would replay "b".
    const members = ["c", "b", "a", "d"].map((id) => scheduleMedia(id));

    const result = generated(
      generate(chronological(members), {
        progress: afterSelecting("a", 0),
        through: STARTS_AT + 60_000,
      }),
    );

    expect(result.entries[0]).toMatchObject({
      mediaItemId: "d",
      playbackIndex: 3,
    });
  });

  it("falls back to the recorded position when the last selection left the collection", () => {
    // "b" at position 1 was removed; "c", which followed it, now holds 1.
    const members = ["a", "c", "d"].map((id) => scheduleMedia(id));

    const result = generated(
      generate(chronological(members), {
        progress: afterSelecting("b", 1),
        through: STARTS_AT + 60_000,
      }),
    );

    expect(result.entries[0]).toMatchObject({
      mediaItemId: "c",
      playbackIndex: 1,
    });
  });

  it("takes the recorded position modulo a collection that has shrunk", () => {
    const members = [scheduleMedia("a"), scheduleMedia("b")];

    const result = generated(
      generate(chronological(members), {
        progress: afterSelecting("gone", 5),
        through: STARTS_AT + 60_000,
      }),
    );

    expect(result.entries[0]?.mediaItemId).toBe("b");
    expect(result.entries[0]?.playbackIndex).toBe(1);
  });

  it("skips unschedulable members after the last selection and loops", () => {
    const members = [
      scheduleMedia("a"),
      scheduleMedia("gone", { status: "missing" }),
      scheduleMedia("c"),
    ];

    const result = generated(
      generate(chronological(members), {
        progress: afterSelecting("a", 0),
        through: STARTS_AT + 3 * 60_000,
      }),
    );

    expect(mediaIds(result.entries)).toEqual(["c", "a", "c"]);
  });

  it.each([
    ["missing", { status: "missing" }],
    ["probe_failed", { status: "probe_failed" }],
    ["a null duration", { durationMs: null }],
    ["a duration under the floor", { durationMs: 999 }],
  ] as const)(
    "skips a member with %s and records the last selection",
    (_label, overrides) => {
      const members = [
        scheduleMedia("a"),
        scheduleMedia("skipped", overrides),
        scheduleMedia("c"),
      ];

      const result = generated(
        generate(chronological(members), { through: STARTS_AT + 3 * 60_000 }),
      );

      expect(mediaIds(result.entries)).toEqual(["a", "c", "a"]);
      expect(result.entries.map((entry) => entry.playbackIndex)).toEqual([
        0, 2, 0,
      ]);
      expect(result.progress).toEqual(afterSelecting("a", 0));
    },
  );

  it("returns unschedulable for an empty collection", () => {
    expect(generate(chronological([]))).toEqual({
      kind: "unschedulable",
      reason: "empty_collection",
    });
  });

  it("returns unschedulable for an all-unschedulable collection", () => {
    const members = [
      scheduleMedia("a", { status: "missing" }),
      scheduleMedia("b", { durationMs: 10 }),
    ];

    expect(generate(chronological(members))).toEqual({
      kind: "unschedulable",
      reason: "no_schedulable_members",
    });
  });

  it("terminates with one schedulable member among 1,000 unschedulable ones", () => {
    const members = Array.from({ length: 1000 }, (_, index) =>
      scheduleMedia(`missing-${index}`, { status: "missing" }),
    );
    members.splice(600, 0, scheduleMedia("only"));

    const result = generated(
      generate(chronological(members), { through: STARTS_AT + 3 * 60_000 }),
    );

    expect(mediaIds(result.entries)).toEqual(["only", "only", "only"]);
    expect(result.progress).toEqual(afterSelecting("only", 600));
  });
});

describe("generateScheduleEntries: episode order", () => {
  // Saved order differs from episode order: e3, e1, e2.
  const members = [
    scheduleMedia("e3", { seriesTmdbId: 1, seasonNumber: 1, episodeNumber: 3 }),
    scheduleMedia("e1", { seriesTmdbId: 1, seasonNumber: 1, episodeNumber: 1 }),
    scheduleMedia("e2", { seriesTmdbId: 1, seasonNumber: 1, episodeNumber: 2 }),
  ];
  const episodeSource: ScheduleSource = {
    kind: "collection",
    programmingBlockId: "block-1",
    mediaCollectionId: "collection-1",
    playbackMode: "episode",
    members,
  };

  it("airs the episode order and records each entry's ordered position", () => {
    const result = generated(
      generate(episodeSource, { through: STARTS_AT + 4 * 60_000 }),
    );

    expect(
      result.entries.map((entry) => [
        entry.mediaItemId,
        entry.playbackMode,
        entry.playbackIndex,
      ]),
    ).toEqual([
      ["e1", "episode", 0],
      ["e2", "episode", 1],
      ["e3", "episode", 2],
      ["e1", "episode", 0],
    ]);
    expect(result.progress).toEqual(afterSelecting("e1", 0));
  });

  it("resumes after the last episode it selected", () => {
    const result = generated(
      generate(episodeSource, {
        progress: afterSelecting("e2", 1),
        through: STARTS_AT + 60_000,
      }),
    );

    expect(result.entries[0]?.mediaItemId).toBe("e3");
  });
});

describe("generateScheduleEntries: random collections", () => {
  // Four schedulable members around one that random selection must never pick.
  const members = [
    scheduleMedia("a"),
    scheduleMedia("b"),
    scheduleMedia("gone", { status: "missing" }),
    scheduleMedia("d"),
    scheduleMedia("e"),
  ];
  const twentyEntries = { through: STARTS_AT + 20 * 60_000 };

  it("pins the first 20 selections for a fixed channel seed and collection", () => {
    const result = generated(generate(random(members), twentyEntries));

    expect(
      result.entries.map((entry) => [entry.mediaItemId, entry.playbackIndex]),
    ).toEqual([
      ["e", 0],
      ["e", 1],
      ["d", 2],
      ["e", 3],
      ["e", 4],
      ["b", 5],
      ["d", 6],
      ["e", 7],
      ["d", 8],
      ["d", 9],
      ["b", 10],
      ["a", 11],
      ["a", 12],
      ["a", 13],
      ["a", 14],
      ["a", 15],
      ["d", 16],
      ["e", 17],
      ["e", 18],
      ["a", 19],
    ]);
  });

  it("records the random mode and advances only the selection index", () => {
    const result = generated(
      generate(random(members), {
        progress: atSelectionIndex(5),
        through: STARTS_AT + 2 * 60_000,
      }),
    );

    expect(result.entries[0]).toMatchObject({
      mediaCollectionId: "collection-1",
      playbackMode: "random",
      playbackIndex: 5,
    });
    expect(result.progress).toEqual(atSelectionIndex(7));
  });

  it.each([0, 7, 19])(
    "generates selection index %i alone exactly as the long run does",
    (index) => {
      const longRun = generated(generate(random(members), twentyEntries));

      const alone = generated(
        generate(random(members), {
          progress: atSelectionIndex(index),
          through: STARTS_AT + 60_000,
        }),
      );

      expect(alone.entries[0]?.mediaItemId).toBe(
        longRun.entries[index]?.mediaItemId,
      );
      expect(alone.entries[0]?.playbackIndex).toBe(index);
    },
  );

  it("selects at a very large index without replaying earlier ones", () => {
    const index = Number.MAX_SAFE_INTEGER - 1;

    const result = generated(
      generate(random(members), {
        progress: atSelectionIndex(index),
        through: STARTS_AT + 60_000,
      }),
    );

    expect(result.entries[0]?.playbackIndex).toBe(index);
    expect(result.progress).toEqual(atSelectionIndex(index + 1));
  });

  it("gives two collections on one channel independent sequences", () => {
    const first = generated(
      generate(random(members, "collection-1"), twentyEntries),
    );
    const second = generated(
      generate(random(members, "collection-2"), twentyEntries),
    );

    expect(mediaIds(second.entries)).toEqual(
      "e e a b d d e b a e b a e e a a e d b b".split(" "),
    );
    expect(mediaIds(second.entries)).not.toEqual(mediaIds(first.entries));
  });

  it("starts a new, repeatable order after each progress reset", () => {
    const picks = (resetCount: number) =>
      mediaIds(
        generated(
          generate(random(members), {
            progress: { ...NO_PROGRESS, resetCount },
            ...twentyEntries,
          }),
        ).entries,
      );

    // A count of 0 is the order the pinned selections above record.
    expect(picks(0)).toEqual(
      "e e d e e b d e d d b a a a a a d e e a".split(" "),
    );
    const reshuffled = picks(1);
    expect(reshuffled).not.toEqual(picks(0));
    expect(picks(2)).not.toEqual(reshuffled);
    expect(picks(2)).not.toEqual(picks(0));
    // A second run with the same inputs gives the same new order.
    expect(picks(1)).toEqual(reshuffled);
  });

  it("keeps the reset count in the progress it returns", () => {
    const result = generated(
      generate(random(members), {
        progress: { ...NO_PROGRESS, resetCount: 3, nextSelectionIndex: 5 },
        through: STARTS_AT + 2 * 60_000,
      }),
    );

    expect(result.progress).toEqual({
      ...NO_PROGRESS,
      resetCount: 3,
      nextSelectionIndex: 7,
    });
  });

  it("resumes exactly across chunks", () => {
    const through = STARTS_AT + 2 * HOUR_MS;

    const first = generated(
      generate(random(members), { through, maxEntries: 7 }),
    );
    const second = generated(
      generate(random(members), {
        progress: first.progress,
        startsAt: first.generatedThrough,
        nextSequenceNumber: first.nextSequenceNumber,
        through,
      }),
    );
    const whole = generated(generate(random(members), { through }));

    expect([...first.entries, ...second.entries]).toEqual(whole.entries);
    expect(second.progress).toEqual(whole.progress);
  });

  it("checks each member's schedulability a fixed number of times, however many programs it picks", () => {
    let reads = 0;
    const counted = Array.from({ length: 50 }, (_, index) => {
      const media = scheduleMedia(`counted-${index}`);
      return Object.defineProperty(media, "status", {
        get: () => {
          reads += 1;
          return "available";
        },
      });
    });
    const source = random(counted);

    generated(generate(source, { maxEntries: 1 }));
    const readsForOne = reads;
    reads = 0;
    const many = generated(
      generate(source, { maxEntries: 200, through: STARTS_AT + 12 * HOUR_MS }),
    );

    expect(many.entries).toHaveLength(200);
    expect(reads).toBeLessThanOrEqual(readsForOne);
  });

  it("never calls Math.random", () => {
    const spy = vi.spyOn(Math, "random");
    try {
      generate(random(members), { through: STARTS_AT + 24 * HOUR_MS });

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("generateScheduleEntries: single media items", () => {
  it("loops one item and passes progress through unchanged", () => {
    const progress = { ...afterSelecting("b", 4), nextSelectionIndex: 9 };

    const result = generated(
      generate(singleItem(scheduleMedia("a", { durationMs: 20 * 60_000 })), {
        progress,
      }),
    );

    expect(mediaIds(result.entries)).toEqual(["a", "a", "a"]);
    expect(result.progress).toEqual(progress);
  });

  it("leaves collection fields null", () => {
    const result = generated(generate(singleItem(scheduleMedia("a"))));

    expect(result.entries[0]).toMatchObject({
      programmingBlockId: "block-1",
      mediaCollectionId: null,
      playbackMode: null,
      playbackIndex: null,
    });
  });

  it("returns unschedulable for an unschedulable item", () => {
    expect(
      generate(singleItem(scheduleMedia("a", { status: "missing" }))),
    ).toEqual({ kind: "unschedulable", reason: "media_item_unschedulable" });
  });
});

describe("generateScheduleEntries: bounds and timing", () => {
  it("produces contiguous integer times and consecutive sequence numbers", () => {
    const members = [
      scheduleMedia("a", { durationMs: 1_320_123 }),
      scheduleMedia("b", { durationMs: 2_700_001 }),
    ];

    const result = generated(
      generate(chronological(members), {
        nextSequenceNumber: 41,
        through: STARTS_AT + 6 * HOUR_MS,
      }),
    );

    expect(result.entries[0]?.startsAt).toBe(STARTS_AT);
    result.entries.forEach((entry, index) => {
      expect(Number.isInteger(entry.startsAt)).toBe(true);
      expect(entry.endsAt - entry.startsAt).toBe(entry.durationMs);
      expect(entry.sequenceNumber).toBe(41 + index);
      if (index > 0) {
        expect(entry.startsAt).toBe(result.entries[index - 1]?.endsAt);
      }
    });
    expect(result.nextSequenceNumber).toBe(41 + result.entries.length);
    expect(result.generatedThrough).toBe(result.entries.at(-1)?.endsAt);
  });

  it("lets the last entry overrun through, and starts no entry at or past it", () => {
    const result = generated(
      generate(singleItem(scheduleMedia("a", { durationMs: 25 * 60_000 })), {
        through: STARTS_AT + HOUR_MS,
      }),
    );

    expect(result.entries).toHaveLength(3);
    expect(result.generatedThrough).toBe(STARTS_AT + 75 * 60_000);
  });

  it("generates nothing when the window is already covered", () => {
    const result = generated(
      generate(chronological([scheduleMedia("a")]), {
        progress: afterSelecting("a", 3),
        nextSequenceNumber: 12,
        through: STARTS_AT,
      }),
    );

    expect(result).toEqual({
      kind: "generated",
      entries: [],
      progress: afterSelecting("a", 3),
      nextSequenceNumber: 12,
      generatedThrough: STARTS_AT,
      deferred: false,
    });
  });

  it("stops at maxEntries for a floor-length item over 72 hours and resumes exactly", () => {
    const source = singleItem(scheduleMedia("a", { durationMs: 1000 }));
    const through = STARTS_AT + SCHEDULE_HORIZON_MS;

    const first = generated(generate(source, { through, maxEntries: 500 }));
    const second = generated(
      generate(source, {
        progress: first.progress,
        startsAt: first.generatedThrough,
        nextSequenceNumber: first.nextSequenceNumber,
        through,
        maxEntries: 500,
      }),
    );
    const whole = generated(generate(source, { through, maxEntries: 1000 }));

    expect(first.entries).toHaveLength(500);
    expect(first.generatedThrough).toBe(STARTS_AT + 500 * 1000);
    expect([...first.entries, ...second.entries]).toEqual(whole.entries);
    expect(second.generatedThrough).toBe(whole.generatedThrough);
  });

  it("resumes a chronological collection exactly across chunks", () => {
    const source = chronological([
      scheduleMedia("a"),
      scheduleMedia("gone", { status: "missing" }),
      scheduleMedia("c"),
      scheduleMedia("d"),
    ]);
    const through = STARTS_AT + 2 * HOUR_MS;

    const first = generated(generate(source, { through, maxEntries: 7 }));
    const second = generated(
      generate(source, {
        progress: first.progress,
        startsAt: first.generatedThrough,
        nextSequenceNumber: first.nextSequenceNumber,
        through,
      }),
    );
    const whole = generated(generate(source, { through }));

    expect([...first.entries, ...second.entries]).toEqual(whole.entries);
    expect(second.progress).toEqual(whole.progress);
  });

  it("returns the same output for the same input", () => {
    const source = chronological([
      scheduleMedia("a", { durationMs: 1_800_000 }),
      scheduleMedia("b", { status: "probe_failed" }),
      scheduleMedia("c", { durationMs: 2_400_000 }),
    ]);
    const options = {
      progress: afterSelecting("a", 0),
      through: STARTS_AT + 24 * HOUR_MS,
    };

    expect(generate(source, options)).toEqual(generate(source, options));
  });
});

describe("generateScheduleEntries: turn sizes", () => {
  const members = [
    scheduleMedia("a", { durationMs: 22 * 60_000 }),
    scheduleMedia("b", { durationMs: 22 * 60_000 }),
    scheduleMedia("c", { durationMs: 22 * 60_000 }),
    scheduleMedia("d", { durationMs: 22 * 60_000 }),
  ];
  const DAY = STARTS_AT + 24 * HOUR_MS;

  it("stops after a program count and reports what the turn accumulated", () => {
    const result = generated(
      generate(chronological(members), {
        through: DAY,
        turn: { kind: "programs", target: 3, accumulated: 0 },
      }),
    );

    expect(mediaIds(result.entries)).toEqual(["a", "b", "c"]);
    expect(result.turn).toEqual({
      kind: "programs",
      target: 3,
      accumulated: 3,
    });
  });

  it("continues a turn from what it already accumulated", () => {
    const result = generated(
      generate(chronological(members), {
        through: DAY,
        progress: afterSelecting("a", 0),
        turn: { kind: "programs", target: 3, accumulated: 1 },
      }),
    );

    expect(mediaIds(result.entries)).toEqual(["b", "c"]);
    expect(result.turn?.accumulated).toBe(3);
  });

  it("ends an airtime turn once accumulated airtime meets or passes the target", () => {
    const result = generated(
      generate(chronological(members), {
        through: DAY,
        turn: { kind: "airtime", target: 60 * 60_000, accumulated: 0 },
      }),
    );

    expect(mediaIds(result.entries)).toEqual(["a", "b", "c"]);
    expect(result.turn?.accumulated).toBe(66 * 60_000);
  });

  it("reports an unfinished turn when maxEntries stops it first", () => {
    const result = generated(
      generate(chronological(members), {
        through: DAY,
        maxEntries: 2,
        turn: { kind: "programs", target: 3, accumulated: 0 },
      }),
    );

    expect(mediaIds(result.entries)).toEqual(["a", "b"]);
    expect(result.turn?.accumulated).toBe(2);
  });

  it("generates nothing for a turn that is already complete", () => {
    const result = generated(
      generate(chronological(members), {
        through: DAY,
        turn: { kind: "programs", target: 3, accumulated: 3 },
      }),
    );

    expect(result.entries).toEqual([]);
  });

  it("runs to through without a turn, as a single loop always has", () => {
    const result = generated(
      generate(chronological(members), { through: STARTS_AT + HOUR_MS }),
    );

    expect(result.entries).toHaveLength(3);
    expect(result.turn).toBeUndefined();
  });
});

describe("generateScheduleEntries: a hard end", () => {
  // Episodes of 40, 20, and 30 minutes, so fit depends on which comes next.
  const members = [
    scheduleMedia("a", { durationMs: 40 * 60_000 }),
    scheduleMedia("b", { durationMs: 20 * 60_000 }),
    scheduleMedia("c", { durationMs: 30 * 60_000 }),
  ];

  it("selects a program that ends exactly at the hard end and stops there", () => {
    const result = generated(
      generate(chronological(members), {
        through: STARTS_AT + 2 * HOUR_MS,
        hardEnd: STARTS_AT + 60 * 60_000,
      }),
    );

    expect(mediaIds(result.entries)).toEqual(["a", "b"]);
    expect(result.generatedThrough).toBe(STARTS_AT + 60 * 60_000);
    expect(result.deferred).toBe(true);
  });

  it("defers the next program past the hard end without searching later ones or advancing progress", () => {
    const result = generated(
      generate(chronological(members), {
        through: STARTS_AT + 2 * HOUR_MS,
        hardEnd: STARTS_AT + 85 * 60_000,
      }),
    );

    // c (30 minutes) would end at 90; b would fit but is never searched for.
    expect(mediaIds(result.entries)).toEqual(["a", "b"]);
    expect(result.generatedThrough).toBe(STARTS_AT + 60 * 60_000);
    expect(result.progress).toEqual(afterSelecting("b", 1));
    expect(result.deferred).toBe(true);
  });

  it("is not deferred when through, not the hard end, stops generation", () => {
    const result = generated(
      generate(chronological(members), {
        through: STARTS_AT + 30 * 60_000,
        hardEnd: STARTS_AT + 2 * HOUR_MS,
      }),
    );

    expect(mediaIds(result.entries)).toEqual(["a"]);
    expect(result.deferred).toBe(false);
  });

  it("leaves random progress at the deferred selection", () => {
    const result = generated(
      generate(random([scheduleMedia("x", { durationMs: 40 * 60_000 })]), {
        through: STARTS_AT + 2 * HOUR_MS,
        hardEnd: STARTS_AT + 60 * 60_000,
      }),
    );

    expect(result.entries).toHaveLength(1);
    expect(result.progress).toEqual(atSelectionIndex(1));
  });
});
