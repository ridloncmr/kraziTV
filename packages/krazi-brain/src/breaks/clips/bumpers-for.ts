import type { BumperClip } from "../contracts.js";

/** The bumpers that can serve one side of a break, and the shuffle they share. */
interface ServingBumpers {
  cycleKey: string;
  clips: readonly BumperClip[];
  /**
   * Whether the last break may hold a bumper back at one turn only. True once a
   * series has a bumper of its own, because its cycle and the others then share
   * the owner's bumpers, and one could always be just before another's turn.
   */
  holdsOnce: boolean;
}

/**
 * Finds the bumpers that can lead into or back from a break in a program of
 * one series, or of none. A series with a bumper of its own shuffles it with
 * those for every program, in a cycle no other show takes turns from. Any
 * other program shares one cycle, where those made for no series stand in. The
 * rest are left out before the shuffle, so passing them over costs no turn.
 */
export function bumpersFor(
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
    holdsOnce: bumpers.some(
      ({ madeFor }) => typeof madeFor?.seriesKey === "string",
    ),
  };
}
