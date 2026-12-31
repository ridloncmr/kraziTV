import type { BumperClip } from "../contracts.js";

/**
 * How many of a show's breaks may hold a bumper back because the break before
 * aired it, before it airs there anyway. Fewer makes bumpers air in two breaks
 * running more often; more makes the held one wait longer. This is the fewest
 * that kept such breaks under 2% in the lineups BRAND-014 measured, but for one
 * accepted at 4.4%: six shows sharing two owner's bumpers that face either way.
 */
export const MOST_BREAKS_HELD_BACK = 17;

/** The bumpers that can serve one side of a break, and the shuffle they share. */
interface ServingBumpers {
  cycleKey: string;
  clips: readonly BumperClip[];
  /**
   * Whether the last break may hold a bumper back only so many times. True once
   * a series has a bumper of its own, because its cycle and the others then
   * share the owner's bumpers, and one could always be just before another's
   * turn.
   */
  limitsHolding: boolean;
}

// What was found already, by the bucket it is of. The shuffle keeps each list's
// sorted orders, so a new list for every break would be sorted again for each.
const servingByBucket = new WeakMap<
  readonly BumperClip[],
  Map<string, ServingBumpers>
>();

/**
 * Finds the bumpers that can lead into or back from a break in a program of
 * one series, or of none. A series with a bumper of its own shuffles it with
 * those for every program, in a cycle no other show takes turns from. Any
 * other program shares one cycle, where those made for no series stand in. The
 * rest are left out before the shuffle, so passing them over costs no turn. The
 * same array must hold the same bumpers every time, because its lists are kept.
 */
export function bumpersFor(
  bumpers: readonly BumperClip[],
  direction: "out" | "in",
  programSeriesKey: string | null,
): ServingBumpers {
  const known =
    servingByBucket.get(bumpers) ?? new Map<string, ServingBumpers>();
  servingByBucket.set(bumpers, known);
  const key = JSON.stringify([direction, programSeriesKey]);
  const serving =
    known.get(key) ?? findServing(bumpers, direction, programSeriesKey);
  known.set(key, serving);
  return serving;
}

/** Works out what `bumpersFor` keeps. */
function findServing(
  bumpers: readonly BumperClip[],
  direction: "out" | "in",
  programSeriesKey: string | null,
): ServingBumpers {
  const facing = bumpers.filter(
    (bumper) => bumper.direction === null || bumper.direction === direction,
  );
  const ownKey = facing.some(
    ({ madeFor }) => madeFor?.seriesKey === programSeriesKey,
  )
    ? programSeriesKey
    : null;
  return {
    cycleKey:
      ownKey === null ? `bumper:${direction}` : `bumper:${direction}:${ownKey}`,
    clips: facing.filter(
      ({ madeFor }) => madeFor === undefined || madeFor.seriesKey === ownKey,
    ),
    limitsHolding: bumpers.some(
      ({ madeFor }) => typeof madeFor?.seriesKey === "string",
    ),
  };
}
