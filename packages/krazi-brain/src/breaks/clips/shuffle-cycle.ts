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
  /** The last item to play. It does not play again next while another may. */
  lastMediaItemId: string | null;
  /**
   * Items whose turn came when they could not be placed, longest wait first.
   * They go before the rest and wait through as many cycles as it takes, or
   * one that seldom fits would lose its chance to another by luck each cycle.
   */
  heldMediaItemIds: readonly string[];
  /**
   * Items held since an earlier cycle that have played in this one before
   * their turn in it came. That turn is spent, so none plays twice in a cycle.
   */
  earlyMediaItemIds: readonly string[];
  /**
   * How many turns each held item has lost to `takeNextHoldingAtMost` alone
   * since it last played. Absent when none has, as in every other shuffle.
   */
  timesHeldBack?: Readonly<Record<string, number>>;
}

/** Where every shuffle starts. */
export const SHUFFLE_START: ShuffleProgress = {
  cycle: 0,
  placeMediaItemId: null,
  lastMediaItemId: null,
  heldMediaItemIds: [],
  earlyMediaItemIds: [],
};

/**
 * What the caller makes of the item whose turn has come: it plays; it loses
 * the turn until the next cycle; it is held and goes first next time; or
 * nothing plays now and it keeps its turn. An item already held had its turn,
 * so it has none to lose and stays held.
 */
export type TurnVerdict = "play" | "lose_turn" | "hold" | "stop";

/** An item as the shuffle sees it: an identity and nothing else. */
interface ShuffleItem {
  mediaItemId: string;
}

/** The item to play, and the shuffle's progress once it has. */
interface Taken<Item> {
  item: Item;
  progress: ShuffleProgress;
}

/**
 * Finds the next item to play after `progress`, or null when none may. Every
 * item that can be placed plays once in a cycle before any plays again, and
 * the last to play is held until no other may. Anything in `avoid`, for what
 * the caller aired more recently from elsewhere, is held even longer. Turns are
 * used up only when something plays: a search that ends in null leaves the
 * caller's progress as it stands.
 */
export function takeNext<Item extends ShuffleItem>(
  items: readonly Item[],
  seed: number,
  progress: ShuffleProgress,
  judge: (item: Item) => TurnVerdict,
  avoid: ReadonlySet<string> = new Set(),
): Taken<Item> | null {
  const { lastMediaItemId } = progress;
  const recent =
    lastMediaItemId === null ? avoid : new Set([...avoid, lastMediaItemId]);
  // The last to play here may be long past, so it goes before one to avoid.
  for (const held of [recent, avoid, new Set<string>()]) {
    const taken = takeInTurn(items, seed, progress, (item) => {
      const verdict = judge(item);
      return held.has(item.mediaItemId) && verdict !== "lose_turn"
        ? "hold"
        : verdict;
    });
    if (taken === "stop") return null;
    if (taken !== null) return taken;
  }
  return null;
}

/**
 * Finds the next item as `takeNext` does, but lets `avoid` hold an item back at
 * `mostTimes` turns only, and then plays it, avoided or not. For several cycles
 * that share items, where one could play an item just before another's turn for
 * it every time, and the other would never play it.
 */
export function takeNextHoldingAtMost<Item extends ShuffleItem>(
  mostTimes: number,
  items: readonly Item[],
  seed: number,
  progress: ShuffleProgress,
  judge: (item: Item) => TurnVerdict,
  avoid: ReadonlySet<string>,
): Taken<Item> | null {
  const before = progress.timesHeldBack ?? {};
  const avoided = new Set(
    [...avoid].filter((id) => (before[id] ?? 0) < mostTimes),
  );
  const taken = takeNext(items, seed, progress, judge, avoided);
  if (taken === null) return null;

  const playedId = taken.item.mediaItemId;
  const held = new Set(taken.progress.heldMediaItemIds);
  // The last to play can go again before the search reaches the item whose turn
  // it was, which must still count as held.
  const due = takeNext(items, seed, progress, judge)?.item.mediaItemId;
  if (due !== undefined && due !== playedId && avoided.has(due)) held.add(due);

  // The last to play here waits a turn anyway, so that is not counted.
  const lostTurn = new Set(
    items
      .filter(
        (item) =>
          avoided.has(item.mediaItemId) &&
          item.mediaItemId !== progress.lastMediaItemId &&
          judge(item) === "play",
      )
      .map(idOf),
  );
  const timesHeldBack = Object.fromEntries(
    [...held].flatMap((id) => {
      const times = (before[id] ?? 0) + (lostTurn.has(id) ? 1 : 0);
      return times > 0 ? [[id, times] as const] : [];
    }),
  );
  const { timesHeldBack: _, ...rest } = taken.progress;
  return {
    item: taken.item,
    progress: {
      ...rest,
      heldMediaItemIds: [...held],
      ...(Object.keys(timesHeldBack).length > 0 ? { timesHeldBack } : {}),
    },
  };
}

/**
 * Offers items to `judge` until one plays: those held, then the turns left in
 * this cycle, then the next cycle's, which together reach every item. Null
 * means none may play, and "stop" that `judge` ended the search.
 */
function takeInTurn<Item extends ShuffleItem>(
  items: readonly Item[],
  seed: number,
  progress: ShuffleProgress,
  judge: (item: Item) => TurnVerdict,
): Taken<Item> | "stop" | null {
  const waiting = heldItems(items, seed, progress);
  for (const [index, item] of waiting.entries()) {
    const verdict = judge(item);
    if (verdict === "stop") return "stop";
    if (verdict !== "play") continue;
    const { mediaItemId } = item;
    return {
      item,
      progress: {
        ...progress,
        lastMediaItemId: mediaItemId,
        heldMediaItemIds: waiting.toSpliced(index, 1).map(idOf),
        earlyMediaItemIds: isTurnAhead(seed, progress, mediaItemId)
          ? [...progress.earlyMediaItemIds, mediaItemId]
          : progress.earlyMediaItemIds,
      },
    };
  }

  const held = new Set(waiting.map(idOf));
  for (const cycle of [progress.cycle, progress.cycle + 1]) {
    const isCurrent = cycle === progress.cycle;
    const early = isCurrent ? progress.earlyMediaItemIds : [];
    const spent = new Set(early);
    const order = cycleOrder(items, seed, cycle);
    const first = isCurrent ? firstTurn(order, seed, progress) : 0;
    for (let turn = first; turn < order.items.length; turn += 1) {
      const item = order.items[turn];
      if (item === undefined) break;
      const { mediaItemId } = item;
      if (held.has(mediaItemId) || spent.has(mediaItemId)) continue;
      const verdict = judge(item);
      if (verdict === "stop") return "stop";
      if (verdict === "hold") held.add(mediaItemId);
      if (verdict === "play") {
        return {
          item,
          progress: {
            cycle,
            placeMediaItemId: mediaItemId,
            lastMediaItemId: mediaItemId,
            heldMediaItemIds: [...held],
            earlyMediaItemIds: early,
          },
        };
      }
    }
  }
  return null;
}

/** An item's identity, for mapping. */
function idOf({ mediaItemId }: ShuffleItem): string {
  return mediaItemId;
}

/** The held items still in the set, longest wait first. */
function heldItems<Item extends ShuffleItem>(
  items: readonly Item[],
  seed: number,
  { cycle, heldMediaItemIds }: ShuffleProgress,
): readonly Item[] {
  if (heldMediaItemIds.length === 0) return [];
  // Any cycle's order holds them all, and knows where each is.
  const order = cycleOrder(items, seed, cycle);
  return heldMediaItemIds.flatMap(
    (id) => order.items[order.placeOf.get(id) ?? -1] ?? [],
  );
}

/** Whether an item's turn in the current cycle is still to come. */
function isTurnAhead(
  seed: number,
  { cycle, placeMediaItemId }: ShuffleProgress,
  mediaItemId: string,
): boolean {
  if (placeMediaItemId === null) return true;
  const placeOf = (id: string) => ({
    key: orderKey(seed, cycle, id),
    mediaItemId: id,
  });
  return comparePlaces(placeOf(mediaItemId), placeOf(placeMediaItemId)) > 0;
}

/** A set's items in the order one cycle takes them, and each one's place in it. */
interface CycleOrder<Item> {
  items: readonly Item[];
  placeOf: ReadonlyMap<string, number>;
}

/**
 * Where in the current cycle's order its turns still to come begin. An item's
 * place comes from its identity alone, so the last one still marks the place
 * after it has left the set.
 */
function firstTurn(
  { items, placeOf }: CycleOrder<ShuffleItem>,
  seed: number,
  progress: ShuffleProgress,
): number {
  if (progress.placeMediaItemId === null) return 0;
  const place = placeOf.get(progress.placeMediaItemId);
  if (place !== undefined) return place + 1;
  const next = items.findIndex(({ mediaItemId }) =>
    isTurnAhead(seed, progress, mediaItemId),
  );
  return next === -1 ? items.length : next;
}

// Orders already sorted, by the set they are of. A chunk of generation takes
// thousands of turns from the same sets, and sorting a large bucket for each
// would block the server for seconds. An order goes when its set does.
const sortedOrders = new WeakMap<object, Map<string, CycleOrder<unknown>>>();

/**
 * The items sorted by their keys for one cycle, and by ID on a tie. The same
 * array must hold the same items every time, because its orders are kept.
 */
function cycleOrder<Item extends ShuffleItem>(
  items: readonly Item[],
  seed: number,
  cycle: number,
): CycleOrder<Item> {
  const orders = sortedOrders.get(items) ?? new Map<string, CycleOrder<Item>>();
  sortedOrders.set(items, orders);
  const cacheKey = `${seed}:${cycle}`;
  const known = orders.get(cacheKey);
  if (known !== undefined) return known as CycleOrder<Item>;
  const sorted = items
    .map((item) => ({ item, key: orderKey(seed, cycle, item.mediaItemId) }))
    .sort((a, b) =>
      comparePlaces(
        { key: a.key, mediaItemId: a.item.mediaItemId },
        { key: b.key, mediaItemId: b.item.mediaItemId },
      ),
    )
    .map(({ item }) => item);
  const order = {
    items: sorted,
    placeOf: new Map(
      sorted.map(({ mediaItemId }, place) => [mediaItemId, place]),
    ),
  };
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
