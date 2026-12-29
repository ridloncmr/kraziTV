import { LOOK_AHEAD_MS, ON_TIME_MS } from "../breaks/ad-amounts.js";
import { guessAdTime, isReservationNear } from "../breaks/ad-time.js";
import {
  hasClipProgress,
  hasCommercialsOrFiller,
} from "../breaks/clips/fill-break.js";
import type { BreakInputs, UpcomingProgram } from "../breaks/contracts.js";
import { addBreaks, hasClips, toProgram } from "../breaks/entry-breaks.js";
import type {
  CollectionProgress,
  GeneratedScheduleEntry,
  InfomercialProgress,
} from "../schedule/contracts.js";
import type { GeneratedBlock, LatestTurn } from "./contracts.js";
import type {
  GenerateProgrammingOptions,
  runProgramming,
} from "./generate-programming.js";
import {
  findNightInEffect,
  hasInfomercialAt,
  infomercialsHoldUntil,
} from "./infomercials/window-programs.js";
import { activeRulesHoldUntil } from "./rules/active-rules.js";

/** Where a run stands right after an entry, with the entry last in `entries`. */
interface RunSoFar {
  blocks: readonly GeneratedBlock[];
  entries: readonly GeneratedScheduleEntry[];
  progress: readonly CollectionProgress[];
  infomercialProgress: InfomercialProgress | null;
}

/** How long a run's entries last beyond their media. */
export interface EntryTiming {
  /** Returns the entry just generated with its breaks, before the next one starts. */
  timeEntry(
    entry: GeneratedScheduleEntry,
    soFar: RunSoFar,
    reservation: { startsAt: number | null; isEntered: boolean },
  ): GeneratedScheduleEntry;
  /** Ends the run once its entries' own lengths pass this; a dry run needs no more. */
  stopAfterMediaMs: number;
}

/**
 * Gives every entry of a run its breaks, or returns undefined when nothing
 * could air in one, so a channel with empty buckets generates as it did before
 * breaks existed. `run` is generation itself, which the look-ahead calls.
 */
export function breakTiming(
  options: GenerateProgrammingOptions,
  run: typeof runProgramming,
): EntryTiming | undefined {
  const { breaks, infomercials } = options;
  if (
    breaks === undefined ||
    // Entries still carry what earlier breaks aired after a bucket is emptied,
    // so filling it again does not start its shuffle over.
    (!hasClips(breaks) && !hasClipProgress(breaks.progress))
  ) {
    return undefined;
  }
  return {
    stopAfterMediaMs: Infinity,
    timeEntry: (entry, soFar, { startsAt, isEntered }) =>
      addBreaks({
        entry,
        previous: soFar.entries.at(-2),
        ahead:
          isEntered || !hasClips(breaks)
            ? []
            : programsAhead(entry, soFar, startsAt, options, breaks, run),
        reservationStartsAt: startsAt,
        isInReservation: isEntered,
        nightAt: (instant) =>
          infomercials === undefined
            ? null
            : findNightInEffect(infomercials, instant, options.timeZone),
        hasInfomercialAt: (instant) =>
          infomercials !== undefined &&
          hasInfomercialAt(
            { ...infomercials, progress: soFar.infomercialProgress },
            {
              startsAt: instant,
              timeZone: options.timeZone,
              channelSeed: options.channelSeed,
            },
          ),
        channelSeed: options.channelSeed,
        timeZone: options.timeZone,
        inputs: breaks,
      }),
  };
}

/**
 * Lists the programs that would follow an entry if no reservation came, by a
 * dry run from where generation stands, as a new chunk would continue it.
 * Nothing it draws, blocks and progress included, reaches the real run. It
 * ends once the programs' own lengths, the entry's included, pass the
 * look-ahead, and always holds the next program when there is one. With a
 * reservation near it lists only what would air before it without breaks,
 * because breaks may push none of that out, each with the last instant it would
 * still be chosen. That run is given the reservations, because the infomercial
 * window gives way to a show when its next program would cross one.
 */
function programsAhead(
  entry: GeneratedScheduleEntry,
  soFar: RunSoFar,
  reservationStartsAt: number | null,
  options: GenerateProgrammingOptions,
  breaks: BreakInputs,
  run: typeof runProgramming,
): UpcomingProgram[] {
  const { infomercials } = options;
  const nearStartsAt = isReservationNear(entry.startsAt, reservationStartsAt)
    ? reservationStartsAt
    : null;
  const guess = (program: UpcomingProgram) =>
    nearStartsAt === null && hasCommercialsOrFiller(breaks.buckets)
      ? guessAdTime(program, breaks.settings)
      : 0;
  const result = run(
    {
      ...options,
      reservations: nearStartsAt === null ? [] : options.reservations,
      latestTurn: turnSoFar(options.latestTurn, soFar),
      progress: soFar.progress,
      infomercials: infomercials && {
        ...infomercials,
        progress: soFar.infomercialProgress,
      },
      startsAt: entry.endsAt + guess(toProgram(entry, breaks)),
      through: nearStartsAt ?? Infinity,
      maxEntries: Infinity,
      createBlockId: () => "dry-run",
    },
    {
      stopAfterMediaMs: LOOK_AHEAD_MS + ON_TIME_MS - entry.durationMs,
      timeEntry: (next) => ({
        ...next,
        endsAt: next.endsAt + guess(toProgram(next, breaks)),
      }),
    },
  );
  if (result.kind !== "generated") return [];
  if (nearStartsAt === null) {
    return result.entries.map((next) => toProgram(next, breaks));
  }
  let rulesHoldUntil = -Infinity;
  let { infomercialProgress } = soFar;
  const ahead = result.entries.filter(
    ({ startsAt }) => startsAt < nearStartsAt,
  );
  return ahead.map((next) => {
    const program = toProgram(next, breaks);
    const windowHoldsUntil =
      infomercials === undefined
        ? nearStartsAt
        : infomercialsHoldUntil(
            { ...infomercials, progress: infomercialProgress },
            {
              startsAt: next.startsAt,
              reservationStartsAt: nearStartsAt,
              timeZone: options.timeZone,
              channelSeed: options.channelSeed,
            },
            nearStartsAt,
          );
    infomercialProgress = next.infomercialProgress ?? infomercialProgress;
    // No rule is asked where the window airs its own.
    if (program.isInfomercial === true) {
      return { ...program, latestStartsAt: windowHoldsUntil - 1 };
    }
    if (next.startsAt >= rulesHoldUntil) {
      rulesHoldUntil = activeRulesHoldUntil(
        options.rules,
        options.assignments,
        next.startsAt,
        options.timeZone,
        nearStartsAt,
      );
    }
    return {
      ...program,
      latestStartsAt: Math.min(rulesHoldUntil, windowHoldsUntil) - 1,
    };
  });
}

/** The latest turn with all it has aired, as the next chunk would load it. */
function turnSoFar(
  kept: LatestTurn | undefined,
  { blocks, entries }: RunSoFar,
): LatestTurn | undefined {
  const started = blocks.at(-1);
  const turn: LatestTurn | undefined =
    started === undefined
      ? kept
      : {
          block: started,
          airedMediaItemIds: [],
          airedPrograms: 0,
          airedMs: 0,
        };
  if (turn === undefined) return undefined;
  const aired = entries.filter(
    ({ programmingBlockId }) => programmingBlockId === turn.block.id,
  );
  return {
    block: turn.block,
    airedMediaItemIds: [
      ...turn.airedMediaItemIds,
      ...aired.map(({ mediaItemId }) => mediaItemId),
    ],
    airedPrograms: turn.airedPrograms + aired.length,
    airedMs: aired.reduce(
      (total, { durationMs }) => total + durationMs,
      turn.airedMs,
    ),
  };
}
