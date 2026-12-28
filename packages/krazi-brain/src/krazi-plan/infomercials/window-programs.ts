import { clipsAllowedAt } from "../../breaks/clips/clip-hours.js";
import {
  SHUFFLE_START,
  type ShuffleProgress,
  takeNext,
  type TurnVerdict,
} from "../../breaks/clips/shuffle-cycle.js";
import { nextApplicabilityChange } from "../../calendar/applicability.js";
import type { TimeWindow } from "../../calendar/contracts.js";
import type {
  GeneratedScheduleEntry,
  InfomercialProgress,
} from "../../schedule/contracts.js";
import {
  fitsBefore,
  isSchedulableMedia,
} from "../../schedule/schedule-policy.js";
import { hash32 } from "../../schedule/seeded-hash.js";
import type {
  GeneratedBlock,
  Infomercial,
  InfomercialInputs,
  RotationCheckpoint,
} from "../contracts.js";
import { turnlessBlock } from "../rotation/turnless-block.js";
import { findInfomercialNight } from "./infomercial-window.js";

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;

/** One infomercial aired in place of a turn, for the generator to record. */
interface InfomercialAiring {
  /** The block to record, or undefined when the latest one goes on. */
  started: GeneratedBlock | undefined;
  entry: GeneratedScheduleEntry;
  /** The bucket's progress after it, which the entry carries too. */
  progress: InfomercialProgress;
}

/** The instant the next infomercial is chosen for, and what the choice reads. */
interface ChoiceContext {
  startsAt: number;
  /** When the next reservation starts, or undefined when none is ahead. */
  reservationStartsAt: number | undefined;
  timeZone: string;
  channelSeed: number;
}

/** What the window airs at an instant. */
interface Choice {
  night: { opensAt: number; closesAt: number };
  /** The infomercial to air and the shuffle after it, or null when the rules decide. */
  next: { item: Infomercial; shuffle: ShuffleProgress } | null;
  /** The one that kept its turn and ended the search, when one did. */
  waiting: Infomercial | undefined;
}

/**
 * Airs the next infomercial at `startsAt`, or returns null when the rules
 * decide what airs there: the window is not in effect, or the next one would
 * end past **To** or into a Special, and waits for a later night or for the
 * Special to end. Until the night's first has aired, one too long for what is
 * left of it loses its turn instead, so it never keeps the night from having
 * any. A null leaves the progress as it stands. Everything is decided from the
 * instant and the inputs, so chunked generation cannot change the answer.
 */
export function airInfomercial(
  inputs: InfomercialInputs,
  {
    latestBlock,
    state,
    sequenceNumber,
    createBlockId,
    ...context
  }: ChoiceContext & {
    /** The latest block, kept or started by this run, which may be the night's own. */
    latestBlock: GeneratedBlock | undefined;
    state: RotationCheckpoint;
    sequenceNumber: number;
    createBlockId: () => string;
  },
): InfomercialAiring | null {
  const choice = chooseInfomercial(inputs, context);
  if (choice === null || choice.next === null) return null;
  const { startsAt } = context;
  const { night, next } = choice;
  const { item } = next;
  const after: InfomercialProgress = {
    shuffle: next.shuffle,
    lastStartedAt: startsAt,
  };
  const continues =
    latestBlock?.isInfomercialWindow === true &&
    latestBlock.startsAt >= night.opensAt;
  const block = continues
    ? latestBlock
    : {
        ...turnlessBlock(createBlockId(), startsAt, state),
        isInfomercialWindow: true,
      };
  const durationMs = item.durationMs ?? 0;
  return {
    started: continues ? undefined : block,
    entry: {
      mediaItemId: item.mediaItemId,
      title: item.title,
      startsAt,
      endsAt: startsAt + durationMs,
      durationMs,
      infomercialProgress: after,
      sequenceNumber,
      programmingBlockId: block.id,
      mediaCollectionId: null,
      playbackMode: null,
      playbackIndex: null,
    },
    progress: after,
  };
}

/**
 * Chooses what the window airs at an instant, or returns null while it is not in
 * effect. It reads nothing but the instant and the inputs.
 */
function chooseInfomercial(
  inputs: InfomercialInputs,
  { startsAt, reservationStartsAt, timeZone, channelSeed }: ChoiceContext,
): Choice | null {
  const night = findNightInEffect(inputs, startsAt, timeZone);
  if (night === null) return null;
  const { window, programs, progress } = inputs;
  const nightHasStarted =
    progress !== null && progress.lastStartedAt >= night.opensAt;
  const isAllowed = clipsAllowedAt(startsAt, timeZone);
  let waiting: Infomercial | undefined;
  const judge = (program: Infomercial): TurnVerdict => {
    if (!canEverAir(program, window) || !isAllowed(program)) return "lose_turn";
    const durationMs = program.durationMs ?? 0;
    const fitsNight = fitsBefore(startsAt, durationMs, night.closesAt);
    if (!fitsNight && !nightHasStarted) return "lose_turn";
    if (
      fitsNight &&
      fitsBefore(startsAt, durationMs, reservationStartsAt ?? Infinity)
    ) {
      return "play";
    }
    waiting = program;
    return "stop";
  };
  const taken = takeNext(
    programs,
    hash32(`infomercials:${channelSeed}`),
    progress?.shuffle ?? SHUFFLE_START,
    judge,
  );
  if (taken === null) return { night, next: null, waiting };
  return {
    night,
    next: {
      item: taken.item,
      shuffle: {
        ...taken.progress,
        // The shuffle keeps a held one waiting whatever its verdict. Here it
        // would end the night early as soon as the first has aired.
        heldMediaItemIds: taken.progress.heldMediaItemIds.filter((id) =>
          programs.some(
            (program) =>
              program.mediaItemId === id && judge(program) !== "lose_turn",
          ),
        ),
      },
    },
    waiting: undefined,
  };
}

/**
 * Whether the window has an infomercial to start at an instant, going by its
 * hours and **To** alone. A Special only delays one, so it is not asked about.
 */
export function hasInfomercialAt(
  inputs: InfomercialInputs,
  context: Omit<ChoiceContext, "reservationStartsAt">,
): boolean {
  const choice = chooseInfomercial(inputs, {
    ...context,
    reservationStartsAt: undefined,
  });
  return choice !== null && choice.next !== null;
}

/**
 * Returns when the window would first air something other than it does at
 * `startsAt`, or `until` when it airs the same all the way there. A show it
 * leaves the time to counts as the same, so a program that starts before then
 * is never pushed out by the window. The choice can change only where the
 * window or some program's hours open or close, and once the program that
 * decided it can no longer end by **To**, so only those instants are asked.
 */
export function infomercialsHoldUntil(
  inputs: InfomercialInputs,
  context: ChoiceContext,
  until: number,
): number {
  const windows = new Map(
    [inputs.window, ...inputs.programs.flatMap(({ hours }) => hours ?? [])].map(
      (window) => [`${window.startMinute}-${window.endMinute}`, window],
    ),
  );
  const airs = (choice: Choice | null) => choice?.next?.item.mediaItemId;
  const now = chooseInfomercial(inputs, context);
  let choice = now;
  let at = context.startsAt;
  for (;;) {
    const from = at;
    at = Math.min(
      ...[...windows.values()].map((window) =>
        nextApplicabilityChange(
          { dates: { kind: "any" }, weekdays: null, window },
          from,
          context.timeZone,
        ),
      ),
    );
    const decider = choice?.next?.item ?? choice?.waiting;
    if (choice !== null && decider !== undefined) {
      const lastStart = choice.night.closesAt - (decider.durationMs ?? 0);
      if (lastStart >= from) at = Math.min(at, lastStart + 1);
    }
    if (at >= until) return until;
    choice = chooseInfomercial(inputs, { ...context, startsAt: at });
    if (airs(choice) !== airs(now)) return at;
  }
}

/**
 * Returns the night the window is in effect for at an instant, or null: the
 * window is closed, or its bucket holds nothing it could ever air, so there is
 * no window.
 */
export function findNightInEffect(
  { window, programs }: Pick<InfomercialInputs, "window" | "programs">,
  instant: number,
  timeZone: string,
): ReturnType<typeof findInfomercialNight> {
  return programs.some((program) => canEverAir(program, window))
    ? findInfomercialNight(window, instant, timeZone)
    : null;
}

/**
 * Whether the window could ever air a program: it is schedulable, and no
 * longer than an ordinary night from **From** to **To**.
 */
function canEverAir(program: Infomercial, window: TimeWindow): boolean {
  const minutes =
    (window.endMinute - window.startMinute + DAY_MINUTES) % DAY_MINUTES;
  return (
    isSchedulableMedia(program) &&
    (program.durationMs ?? 0) <= minutes * MINUTE_MS
  );
}
