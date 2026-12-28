import { hash32 } from "../../schedule/seeded-hash.js";

/** How far a set of items has played through its shuffle cycles. */
export interface ShuffleProgress {
  /** Which shuffle cycle is playing, from 0. */
  cycle: number;
  /**
   * The last item that took its turn in the cycle's order, which marks the
   * place in it, or null before the first.
   */
  placeMediaItemId: string | null;
  /**
   * The last item to play, so the next cycle does not open with it. A held
   * item plays out of order, so this is not always the place.
   */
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
  placeMediaItemId: null,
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
 * item plays once in a cycle before any plays again, and the one that closed
 * a cycle opens the next only when no other may play. Each item is offered to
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
  const held: string[] = [];
  for (const [index, item] of waiting.entries()) {
    const verdict = judge(item);
    if (verdict === "stop") return null;
    if (verdict === "hold") held.push(item.mediaItemId);
    if (verdict === "play") {
      const rest = waiting.slice(index + 1).map((other) => other.mediaItemId);
      return {
        item,
        progress: {
          ...progress,
          lastMediaItemId: item.mediaItemId,
          heldMediaItemIds: [...held, ...rest],
        },
      };
    }
  }

  const { cycle } = progress;
  const current = takeInOrder(
    remainingTurns(items, seed, progress),
    cycle,
    held,
    judge,
  );
  if (current === "stop") return null;
  if (current !== null) return current;

  // A held item owes its play to its own cycle, and gets a new turn in the
  // next one, so none is carried over. Holding the item that played last
  // keeps it from playing twice in a row without moving any other's place.
  const order = cycleOrder(items, seed, cycle + 1);
  const next = takeInOrder(order, cycle + 1, [], (item) =>
    item.mediaItemId === progress.lastMediaItemId ? "hold" : judge(item),
  );
  if (next === "stop") return null;
  if (next !== null) return next;
  // Nothing else may play, so the last one may again.
  const again = takeInOrder(order, cycle + 1, [], judge);
  return again === "stop" ? null : again;
}

/**
 * Offers `turns` of one cycle in order until one plays, adding those held on
 * the way to `held`. Null means the turns ran out, and "stop" that `judge`
 * ended the search.
 */
function takeInOrder<Item extends ShuffleItem>(
  turns: readonly Item[],
  cycle: number,
  held: readonly string[],
  judge: (item: Item) => TurnVerdict,
): { item: Item; progress: ShuffleProgress } | "stop" | null {
  const nowHeld = [...held];
  for (const item of turns) {
    const { mediaItemId } = item;
    const verdict = judge(item);
    if (verdict === "stop") return "stop";
    if (verdict === "hold") nowHeld.push(mediaItemId);
    if (verdict === "play") {
      return {
        item,
        progress: {
          cycle,
          placeMediaItemId: mediaItemId,
          lastMediaItemId: mediaItemId,
          heldMediaItemIds: nowHeld,
        },
      };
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
  { cycle, placeMediaItemId }: ShuffleProgress,
): readonly Item[] {
  const order = cycleOrder(items, seed, cycle);
  if (placeMediaItemId === null) return order;
  const place = order.findIndex(
    (item) => item.mediaItemId === placeMediaItemId,
  );
  if (place !== -1) return order.slice(place + 1);
  const gone = {
    key: orderKey(seed, cycle, placeMediaItemId),
    mediaItemId: placeMediaItemId,
  };
  return order.filter(
    ({ mediaItemId }) =>
      comparePlaces(
        { key: orderKey(seed, cycle, mediaItemId), mediaItemId },
        gone,
      ) > 0,
  );
}

// Orders already sorted, by the set they are of. A chunk of generation takes
// thousands of turns from the same sets, and sorting a large bucket for each
// would block the server for seconds. An order goes when its set does.
const sortedOrders = new WeakMap<object, Map<string, readonly unknown[]>>();

/**
 * The items sorted by their keys for one cycle, and by ID on a tie. The same
 * array must hold the same items every time, because its orders are kept.
 */
function cycleOrder<Item extends ShuffleItem>(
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
    .sort((a, b) =>
      comparePlaces(
        { key: a.key, mediaItemId: a.item.mediaItemId },
        { key: b.key, mediaItemId: b.item.mediaItemId },
      ),
    )
    .map(({ item }) => item);
  orders.set(cacheKey, order);
  return order;
}

/** Orders two places in one cycle by key, and by ID when their keys are equal. */
function comparePlaces(
  a: { key: number; mediaItemId: string },
  b: { key: number; mediaItemId: string },
): number {
  return a.key - b.key || (a.mediaItemId < b.mediaItemId ? -1 : 1);
}

/**
 * An item's key in one cycle. It depends on no other item, so adding or
 * removing one leaves the order of the rest alone.
 */
function orderKey(seed: number, cycle: number, mediaItemId: string): number {
  return hash32(`shuffle:${seed}:${cycle}:${mediaItemId}`);
}
