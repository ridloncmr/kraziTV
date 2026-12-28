import { clipsAllowedAt } from "../../breaks/clips/clip-hours.js";
import {
  SHUFFLE_START,
  takeNext,
  type TurnVerdict,
} from "../../breaks/clips/shuffle-cycle.js";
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
    startsAt,
    reservationStartsAt,
    timeZone,
    channelSeed,
    latestBlock,
    state,
    sequenceNumber,
    createBlockId,
  }: {
    startsAt: number;
    /** When the next reservation starts, or undefined when none is ahead. */
    reservationStartsAt: number | undefined;
    timeZone: string;
    channelSeed: number;
    /** The latest block, kept or started by this run, which may be the night's own. */
    latestBlock: GeneratedBlock | undefined;
    state: RotationCheckpoint;
    sequenceNumber: number;
    createBlockId: () => string;
  },
): InfomercialAiring | null {
  const night = findNightInEffect(inputs, startsAt, timeZone);
  if (night === null) return null;
  const { window, programs, progress } = inputs;
  const nightHasStarted =
    progress !== null && progress.lastStartedAt >= night.opensAt;
  const isAllowed = clipsAllowedAt(startsAt, timeZone);
  const judge = (program: Infomercial): TurnVerdict => {
    if (!canEverAir(program, window) || !isAllowed(program)) return "lose_turn";
    const durationMs = program.durationMs ?? 0;
    if (!fitsBefore(startsAt, durationMs, night.closesAt)) {
      return nightHasStarted ? "stop" : "lose_turn";
    }
    return fitsBefore(startsAt, durationMs, reservationStartsAt ?? Infinity)
      ? "play"
      : "stop";
  };
  const next = takeNext(
    programs,
    hash32(`infomercials:${channelSeed}`),
    progress?.shuffle ?? SHUFFLE_START,
    judge,
  );
  if (next === null) return null;

  const { item } = next;
  const after: InfomercialProgress = {
    shuffle: {
      ...next.progress,
      // The shuffle keeps a held one waiting whatever its verdict. Here it
      // would end the night early as soon as the first has aired.
      heldMediaItemIds: next.progress.heldMediaItemIds.filter((id) =>
        programs.some(
          (program) =>
            program.mediaItemId === id && judge(program) !== "lose_turn",
        ),
      ),
    },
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
 * Returns the night the window is in effect for at an instant, or null: the
 * window is closed, or its bucket holds nothing it could ever air, so there is
 * no window.
 */
function findNightInEffect(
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
