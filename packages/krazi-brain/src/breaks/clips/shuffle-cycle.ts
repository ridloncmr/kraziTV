import { hash32 } from "../../schedule/seeded-hash.js";

/** How far a set of items has played through its shuffle cycles. */
export interface ShuffleProgress {
  /** Which shuffle cycle is playing, from 0. */
  cycle: number;
  /** The last item to take its turn in the cycle, or null before the first. */
  lastMediaItemId: string | null;
  /**
   * Items whose turn in this cycle came when they could not be placed. They
   * go before the rest of the cycle, so each still plays once in it.
   */
  heldMediaItemIds: readonly string[];
}

/** Where every shuffle starts. */
export const SHUFFLE_START: ShuffleProgress = {
  cycle: 0,
  lastMediaItemId: null,
  heldMediaItemIds: [],
};

/**
 * What the caller makes of the item whose turn has come: it plays; it loses
 * the turn until the next cycle; it is held and goes first next time; or
 * nothing plays now and it keeps its turn.
 */
export type TurnVerdict = "play" | "lose_turn" | "hold" | "stop";

/** An item as the shuffle sees it: an identity and nothing else. */
interface ShuffleItem {
  mediaItemId: string;
}

/**
 * Finds the next item to play after `progress`, or null when none may. Every
 * item plays once in a cycle before any plays again. Each item is offered to
 * `judge` in turn, through the end of the next cycle at most, which reaches
 * every one of them. Turns are used up only when something plays: a search
 * that ends in null leaves the caller's progress as it stands.
 */
export function takeNext<Item extends ShuffleItem>(
  items: readonly Item[],
  seed: number,
  progress: ShuffleProgress,
  judge: (item: Item) => TurnVerdict,
): { item: Item; progress: ShuffleProgress } | null {
  const waiting = progress.heldMediaItemIds.flatMap(
    (id) => items.find((item) => item.mediaItemId === id) ?? [],
  );
  let held: string[] = [];
  for (const [index, item] of waiting.entries()) {
    const verdict = judge(item);
    if (verdict === "stop") return null;
    if (verdict === "hold") held.push(item.mediaItemId);
    if (verdict === "play") {
      const rest = waiting.slice(index + 1).map((other) => other.mediaItemId);
      return {
        item,
        progress: { ...progress, heldMediaItemIds: [...held, ...rest] },
      };
    }
  }

  for (const cycle of [progress.cycle, progress.cycle + 1]) {
    const isCurrent = cycle === progress.cycle;
    // A held item owes its play to its own cycle, and gets a new turn in
    // the next one.
    if (!isCurrent) held = [];
    const turns = isCurrent
      ? remainingTurns(items, seed, progress)
      : cycleOrder(items, seed, cycle);
    for (const item of turns) {
      const verdict = judge(item);
      if (verdict === "stop") return null;
      if (verdict === "hold") held.push(item.mediaItemId);
      if (verdict === "play") {
        return {
          item,
          progress: {
            cycle,
            lastMediaItemId: item.mediaItemId,
            heldMediaItemIds: held,
          },
        };
      }
    }
  }
  return null;
}

/**
 * The items still to take a turn in the current cycle. An item's place comes
 * from its identity alone, so the last one still marks the place after it has
 * left the set.
 */
function remainingTurns<Item extends ShuffleItem>(
  items: readonly Item[],
  seed: number,
  { cycle, lastMediaItemId }: ShuffleProgress,
): readonly Item[] {
  const order = cycleOrder(items, seed, cycle);
  if (lastMediaItemId === null) return order;
  const last = order.findIndex((item) => item.mediaItemId === lastMediaItemId);
  if (last !== -1) return order.slice(last + 1);
  const lastKey = orderKey(seed, cycle, lastMediaItemId);
  return order.filter(
    (item) => orderKey(seed, cycle, item.mediaItemId) > lastKey,
  );
}

/**
 * One cycle's order. A cycle that would open with the item the last one
 * closed on swaps its first two, so nothing plays twice in a row. Two items
 * have no third to swap with, so they keep one order and alternate.
 */
function cycleOrder<Item extends ShuffleItem>(
  items: readonly Item[],
  seed: number,
  cycle: number,
): readonly Item[] {
  if (items.length <= 2) return hashedOrder(items, seed, 0);
  const order = hashedOrder(items, seed, cycle);
  if (cycle === 0) return order;
  const [first, second, ...rest] = order;
  const previous = hashedOrder(items, seed, cycle - 1).at(-1);
  return first !== undefined &&
    second !== undefined &&
    first.mediaItemId === previous?.mediaItemId
    ? [second, first, ...rest]
    : order;
}

// Orders already sorted, by the set they are of. A chunk of generation takes
// thousands of turns from the same sets, and sorting a large bucket for each
// would block the server for seconds. An order goes when its set does.
const sortedOrders = new WeakMap<object, Map<string, readonly unknown[]>>();

/**
 * The items sorted by their keys for one cycle, and by ID on a tie. The same
 * array must hold the same items every time, because its orders are kept.
 */
function hashedOrder<Item extends ShuffleItem>(
  items: readonly Item[],
  seed: number,
  cycle: number,
): readonly Item[] {
  const orders = sortedOrders.get(items) ?? new Map<string, readonly Item[]>();
  sortedOrders.set(items, orders);
  const cacheKey = `${seed}:${cycle}`;
  const known = orders.get(cacheKey);
  if (known !== undefined) return known as readonly Item[];
  const order = items
    .map((item) => ({ item, key: orderKey(seed, cycle, item.mediaItemId) }))
    .sort(
      (a, b) =>
        a.key - b.key || (a.item.mediaItemId < b.item.mediaItemId ? -1 : 1),
    )
    .map(({ item }) => item);
  orders.set(cacheKey, order);
  return order;
}

/**
 * An item's place in one cycle. It depends on no other item, so adding or
 * removing one leaves the order of the rest alone.
 */
function orderKey(seed: number, cycle: number, mediaItemId: string): number {
  return hash32(`shuffle:${seed}:${cycle}:${mediaItemId}`);
}
