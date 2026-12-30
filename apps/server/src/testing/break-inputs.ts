// Gives generation breaks to plan in tests only; production code must never import this module.
import {
  DEFAULT_BREAK_SETTINGS,
  type generateProgramming,
} from "@krazitv/krazi-brain";

import { readClipProgress } from "../schedules/persistence/entry-breaks.js";
import type { loadProgrammingInputs } from "../schedules/persistence/programming-inputs.js";

type BreakInputs = NonNullable<
  Parameters<typeof generateProgramming>[0]["breaks"]
>;

/**
 * The IDs `insertCollectionOfItems` gives what `withBreaks` plays: collections
 * named `ads` and `promos` of this many files, each this long.
 */
export const BREAK_CLIPS = {
  ads: Array.from({ length: 40 }, () => 30_000),
  promos: Array.from({ length: 5 }, () => 15_000),
};

const bucketOf = (prefix: keyof typeof BREAK_CLIPS) =>
  BREAK_CLIPS[prefix].map((durationMs, index) => ({
    mediaItemId: `${prefix}-${index + 1}`,
    durationMs,
    hours: null,
  }));

const BUCKETS: BreakInputs["buckets"] = {
  commercials: bucketOf("ads"),
  filler: [],
  promos: bucketOf("promos"),
  bumpers: [],
  stationIds: [],
};

/**
 * Wraps the loader of a channel's stored inputs so that generation also gets
 * breaks: ads and promos on **Every show**, with points at 7 and 15 minutes into
 * each program, continuing from the clip progress the channel has stored. Mock
 * the module with it, and insert `BREAK_CLIPS` first.
 */
export function withBreaks(load: typeof loadProgrammingInputs) {
  return async (...args: Parameters<typeof loadProgrammingInputs>) => {
    const inputs = await load(...args);
    const breaks: BreakInputs = {
      settings: { ...DEFAULT_BREAK_SETTINGS, clockAlignment: "every_show" },
      buckets: BUCKETS,
      progress: await readClipProgress(args[0], args[1]),
      previousProgramEndsAt: null,
      breakPoints: new Map(
        inputs.collections.flatMap(({ members }) =>
          members.map(({ id }) => [
            id,
            [7, 15].map((minutes) => ({
              offsetMs: minutes * 60_000,
              evidence: "black_or_silence" as const,
            })),
          ]),
        ),
      ),
      movieIds: new Set(),
    };
    return { ...inputs, breaks };
  };
}
