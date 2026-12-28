import { describe, expect, it } from "vitest";

import {
  SHUFFLE_START,
  type ShuffleProgress,
  takeNext,
  type TurnVerdict,
} from "./shuffle-cycle.js";

interface Item {
  mediaItemId: string;
}

const items = (count: number): Item[] =>
  Array.from({ length: count }, (_, index) => ({
    mediaItemId: `item-${index}`,
  }));

/** Plays `count` items, each step judged by `judge`. */
function play(
  set: readonly Item[],
  count: number,
  {
    seed = 7,
    from = SHUFFLE_START,
    judge = () => "play",
  }: {
    seed?: number;
    from?: ShuffleProgress;
    judge?: (item: Item) => TurnVerdict;
  } = {},
) {
  const ids: string[] = [];
  let progress = from;
  for (let step = 0; step < count; step += 1) {
    const next = takeNext(set, seed, progress, judge);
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
