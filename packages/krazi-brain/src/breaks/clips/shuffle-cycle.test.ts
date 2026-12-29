import { describe, expect, it } from "vitest";

import { hash32 } from "../../schedule/seeded-hash.js";
import {
  SHUFFLE_START,
  type ShuffleProgress,
  takeNext,
  takeNextHoldingAtMost,
  type TurnVerdict,
} from "./shuffle-cycle.js";

interface Item {
  mediaItemId: string;
}

const items = (count: number): Item[] =>
  Array.from({ length: count }, (_, index) => ({
    mediaItemId: `item-${index}`,
  }));

const repeatOf = (id: string, count: number) =>
  Array.from({ length: count }, () => id);

/** Plays `count` items, each step judged by `judge`. */
function play(
  set: readonly Item[],
  count: number,
  {
    seed = 7,
    from = SHUFFLE_START,
    judge = () => "play",
    avoid,
  }: {
    seed?: number;
    from?: ShuffleProgress;
    judge?: (item: Item) => TurnVerdict;
    avoid?: ReadonlySet<string>;
  } = {},
) {
  const ids: string[] = [];
  let progress = from;
  for (let step = 0; step < count; step += 1) {
    const next = takeNext(set, seed, progress, judge, avoid);
    if (next === null) break;
    ids.push(next.item.mediaItemId);
    progress = next.progress;
  }
  return { ids, progress };
}

describe("the shuffle cycle", () => {
  it("plays every item once a cycle and none twice in a row, for many seeds and sizes", () => {
    for (let seed = 0; seed < 20; seed += 1) {
      for (const size of [1, 2, 3, 4, 10, 31]) {
        const set = items(size);
        const { ids } = play(set, size * 12, { seed });
        for (let start = 0; start < ids.length; start += size) {
          expect(new Set(ids.slice(start, start + size)).size).toBe(size);
        }
        if (size > 1) {
          expect(ids.some((id, index) => id === ids[index + 1])).toBe(false);
        }
      }
    }
  });

  it("orders each cycle and each seed its own way, whatever order the items arrive in", () => {
    const set = items(10);
    const { ids } = play(set, 20);

    expect(ids.slice(0, 10)).not.toEqual(ids.slice(10));
    expect(play(set, 10, { seed: 8 }).ids).not.toEqual(ids.slice(0, 10));
    expect(play([...set].reverse(), 20).ids).toEqual(ids);
  });

  it("replays and skips nothing when the last item played leaves the set", () => {
    const set = items(10);
    const { ids } = play(set, 10);
    const { progress } = play(set, 4);
    const without = set.filter((item) => item.mediaItemId !== ids[3]);

    expect(play(without, 6, { from: progress }).ids).toEqual(ids.slice(4));
  });

  it("replays and skips nothing when an item joins or leaves part way", () => {
    for (let seed = 0; seed < 60; seed += 1) {
      for (const size of [2, 3, 5]) {
        const set = items(size);
        for (let played = 1; played < size * 3; played += 1) {
          const { ids, progress } = play(set, played, { seed });
          const before = ids.slice(progress.cycle * size);
          /** Everything the cycle under way plays, before and after a change. */
          const cycleWith = (changed: readonly Item[]) => {
            const aired = [...before];
            let from = progress;
            for (;;) {
              const next = takeNext(changed, seed, from, () => "play");
              if (next?.progress.cycle !== progress.cycle) return aired;
              aired.push(next.item.mediaItemId);
              from = next.progress;
            }
          };

          const joined = cycleWith([...set, { mediaItemId: "new" }]);
          expect(new Set(joined).size).toBe(joined.length);
          expect(joined).toEqual(
            expect.arrayContaining(set.map((item) => item.mediaItemId)),
          );

          for (const gone of set) {
            const stayed = set.filter((item) => item !== gone);
            const aired = cycleWith(stayed);
            expect(new Set(aired).size).toBe(aired.length);
            expect(aired).toEqual(
              expect.arrayContaining(stayed.map((item) => item.mediaItemId)),
            );
          }
        }
      }
    }
  });

  it("never plays one twice in a row while another may, whatever loses its turn", () => {
    for (let seed = 0; seed < 100; seed += 1) {
      for (const [day, night] of [
        [2, 1],
        [3, 1],
        [5, 5],
      ] as const) {
        const { ids } = play(
          [
            ...items(day),
            ...items(night).map(({ mediaItemId }) => ({
              mediaItemId: `night-${mediaItemId}`,
            })),
          ],
          day * 8,
          {
            seed,
            judge: ({ mediaItemId }) =>
              mediaItemId.startsWith("night") ? "lose_turn" : "play",
          },
        );
        expect(ids).toHaveLength(day * 8);
        expect(ids.some((id, index) => id === ids[index + 1])).toBe(false);
      }
    }
  });

  it("does not open a cycle with a held item that closed the last one", () => {
    for (let seed = 0; seed < 50; seed += 1) {
      for (const size of [2, 3, 5]) {
        const set = items(size);
        const late = play(set, size, { seed }).ids[0];
        const { progress } = play(set, size - 1, {
          seed,
          judge: (item) => (item.mediaItemId === late ? "hold" : "play"),
        });
        const { ids } = play(set, 2, { seed, from: progress });

        expect(ids[0]).toBe(late);
        expect(ids[1]).not.toBe(late);
      }
    }
  });

  it("plays the last item again when no other may", () => {
    const { ids } = play(items(4), 5, {
      judge: ({ mediaItemId }) =>
        mediaItemId === "item-2" ? "play" : "lose_turn",
    });

    expect(ids).toEqual(repeatOf("item-2", 5));
  });

  it("keeps the turn of an item held again when one behind it plays", () => {
    const set = items(10);
    const { ids } = play(set, 10);
    const { progress } = play(set, 1, {
      judge: ({ mediaItemId }) =>
        mediaItemId === ids[0] ||
        mediaItemId === ids[1] ||
        mediaItemId === ids[2]
          ? "hold"
          : "play",
    });
    const second = play(set, 1, {
      from: progress,
      judge: ({ mediaItemId }) => (mediaItemId === ids[0] ? "hold" : "play"),
    });
    expect(second.ids).toEqual([ids[1]]);

    expect(play(set, 8, { from: second.progress }).ids).toEqual([
      ids[0],
      ids[2],
      ...ids.slice(4),
    ]);
  });

  it("gives an item that loses its turn none until the next cycle", () => {
    const set = items(10);
    const { ids } = play(set, 10);
    const lost = ids[2];
    const { ids: played, progress } = play(set, 5, {
      judge: (item) => (item.mediaItemId === lost ? "lose_turn" : "play"),
    });
    expect(played).toEqual(ids.filter((id) => id !== lost).slice(0, 5));

    const { ids: after } = play(set, 14, { from: progress });
    expect(after.slice(0, 4)).toEqual(ids.slice(6));
    expect(after.slice(4)).toContain(lost);
  });

  it("plays a held item first once it can, and still once in its cycle", () => {
    const set = items(10);
    const { ids } = play(set, 10);
    const { ids: played, progress } = play(set, 3, {
      judge: (item) => (item.mediaItemId === ids[1] ? "hold" : "play"),
    });
    expect(played).toEqual([ids[0], ids[2], ids[3]]);

    expect(play(set, 7, { from: progress }).ids).toEqual([
      ids[1],
      ...ids.slice(4),
    ]);
  });

  it("does not owe a held item two plays in the next cycle", () => {
    const set = items(5);
    const held = play(set, 5).ids[4];
    const { progress } = play(set, 5, {
      judge: (item) => (item.mediaItemId === held ? "hold" : "play"),
    });

    expect(progress.cycle).toBe(1);
    expect(new Set(play(set, 4, { from: progress }).ids).size).toBe(4);
  });

  it("keeps an item held through cycle after cycle, the longest wait first", () => {
    const set = items(8);
    const isLong = (id: string) => /[0-2]$/.test(id);
    for (let seed = 0; seed < 50; seed += 1) {
      let progress = SHUFFLE_START;
      const long: string[] = [];
      for (let round = 0; round < 9; round += 1) {
        // Three cycles of the short ones pass between turns for a long one.
        ({ progress } = play(set, 15, {
          seed,
          from: progress,
          judge: ({ mediaItemId }) => (isLong(mediaItemId) ? "hold" : "play"),
        }));
        const next = play(set, 1, { seed, from: progress });
        long.push(...next.ids);
        progress = next.progress;
      }
      const cycle = long.slice(0, 3);
      expect(new Set(cycle).size).toBe(3);
      expect(cycle.every(isLong)).toBe(true);
      expect(long).toEqual([...cycle, ...cycle, ...cycle]);
    }
  });

  it("does not take a held item's turn when it could not play anyway", () => {
    const set = items(10);
    const { ids } = play(set, 10);
    const { progress } = play(set, 2, {
      judge: ({ mediaItemId }) => (mediaItemId === ids[1] ? "hold" : "play"),
    });
    const later = play(set, 2, {
      from: progress,
      judge: ({ mediaItemId }) =>
        mediaItemId === ids[1] ? "lose_turn" : "play",
    });

    expect(later.ids).toEqual([ids[3], ids[4]]);
    expect(play(set, 1, { from: later.progress }).ids).toEqual([ids[1]]);
  });

  it("holds everything it is to avoid until nothing else may play", () => {
    const set = items(5);
    const { ids } = play(set, 5);
    const avoid = new Set([ids[0] ?? "", ids[2] ?? ""]);

    expect(play(set, 1, { avoid }).ids).toEqual([ids[1]]);
    expect(
      play(set, 1, {
        avoid,
        judge: ({ mediaItemId }) =>
          mediaItemId === ids[2] ? "play" : "lose_turn",
      }).ids,
    ).toEqual([ids[2]]);
  });

  it("plays the last item again before one it is to avoid", () => {
    const set = items(3);
    for (let seed = 0; seed < 20; seed += 1) {
      const from = { ...SHUFFLE_START, lastMediaItemId: "item-0" };
      const avoid = new Set(["item-1", "item-2"]);

      expect(play(set, 1, { seed, from, avoid }).ids).toEqual(["item-0"]);
    }
  });

  it("holds an item to avoid back so many times at most, where asked", () => {
    for (let seed = 0; seed < 100; seed += 1) {
      for (const [size, most] of [
        [2, 1],
        [2, 5],
        [3, 2],
        [4, 3],
      ] as const) {
        const set = items(size);
        let progress = SHUFFLE_START;
        const passedOver = new Map<string, number>();
        // Checked once a run: an `expect` a step costs more than the shuffle.
        const broken: string[] = [];
        for (let step = 0; step < 80; step += 1) {
          const drawn = hash32(`avoid:${seed}:${step}`) % (size - 1);
          const [due = ""] = play(set, 1, { seed, from: progress }).ids;
          const next = takeNextHoldingAtMost(
            most,
            set,
            seed,
            progress,
            () => "play",
            new Set([`item-${drawn}`]),
          );
          const played = next?.item.mediaItemId ?? "";

          // It gives way only once an item has waited as often as it may.
          if (
            played === `item-${drawn}` &&
            progress.timesHeldBack?.[played] !== most
          ) {
            broken.push(`step ${step} played ${played} too soon`);
          }
          passedOver.delete(played);
          if (played !== due) {
            const times = (passedOver.get(due) ?? 0) + 1;
            passedOver.set(due, times);
            if (times > most) {
              broken.push(`step ${step} passed over ${due} again`);
            }
          }
          progress = next?.progress ?? progress;
          if (progress.timesHeldBack?.[played] !== undefined) {
            broken.push(`step ${step} still counts ${played}`);
          }
        }
        expect(broken).toEqual([]);
      }
    }
  });

  it("counts no turn an item could not have taken anyway", () => {
    const next = takeNextHoldingAtMost(
      1,
      items(3),
      7,
      SHUFFLE_START,
      ({ mediaItemId }) => (mediaItemId === "item-0" ? "hold" : "play"),
      new Set(["item-0", "item-1"]),
    );

    expect(next?.item.mediaItemId).toBe("item-2");
    expect(next?.progress.timesHeldBack?.["item-0"]).toBeUndefined();
  });

  it("ends the search on a stop rather than play the last item again", () => {
    const set = items(3);
    const { ids } = play(set, 3);
    const { progress } = play(set, 1, {
      from: { ...SHUFFLE_START, lastMediaItemId: ids[0] ?? null },
      judge: ({ mediaItemId }) => (mediaItemId === ids[1] ? "stop" : "play"),
    });

    expect(progress.placeMediaItemId).toBeNull();
  });

  it("never plays an item twice in a cycle, whatever is held and when", () => {
    const set = items(7);
    for (let seed = 0; seed < 100; seed += 1) {
      const played = new Set<string>();
      let progress = SHUFFLE_START;
      for (let step = 0; step < 60; step += 1) {
        const next = play(set, 1, {
          seed,
          from: progress,
          judge: ({ mediaItemId }) =>
            hash32(`${seed}:${step}:${mediaItemId}`) % 2 === 0
              ? "hold"
              : "play",
        });
        progress = next.progress;
        for (const id of next.ids) {
          const turn = `${progress.cycle}:${id}`;
          expect(played).not.toContain(turn);
          played.add(turn);
        }
      }
    }
  });

  it("takes the turn of an item that played last and may not play now", () => {
    const set = items(5);
    const { ids } = play(set, 5);
    const { progress } = play(set, 1, {
      from: { ...SHUFFLE_START, lastMediaItemId: ids[0] ?? null },
      judge: ({ mediaItemId }) =>
        mediaItemId === ids[0] ? "lose_turn" : "play",
    });

    expect(play(set, 1, { from: progress }).ids).toEqual([ids[2]]);
  });

  it("finds nothing when no item may play, after offering every one", () => {
    const set = items(6);
    const { progress } = play(set, 4);
    const offered = new Set<string>();

    const next = takeNext(set, 7, progress, (item) => {
      offered.add(item.mediaItemId);
      return "lose_turn";
    });

    expect(next).toBeNull();
    expect(offered.size).toBe(6);
    expect(takeNext([], 7, SHUFFLE_START, () => "play")).toBeNull();
  });
});
