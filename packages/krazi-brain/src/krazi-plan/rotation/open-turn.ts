import type { ScheduleSource, TurnSize } from "../../schedule/contracts.js";
import { findUnschedulableReason } from "../../schedule/schedule-policy.js";
import type {
  BlockSource,
  LatestTurn,
  ProgrammingAssignment,
  Reservation,
} from "../contracts.js";
import { reservationEndedTurn } from "../reservations/reservation-programs.js";
import { turnSize } from "../stretches/turn-size.js";
import { findBlockMember, memberSource } from "./rotation.js";

/** The turn generation is running: whose it is, where its entries go, and how far it has to go. */
interface OpenTurn {
  assignmentId: string;
  source: ScheduleSource;
  size: TurnSize;
}

/**
 * Returns the latest turn to continue, or undefined when it is over: an
 * edit or a reservation ended it, its size is met, or its assignment, its
 * member, or the member's mode no longer stands as it did, or its member
 * has nothing left to air. Whether it is still eligible is decided before
 * each program.
 */
export function resumeTurn(
  latest: LatestTurn,
  assignments: readonly ProgrammingAssignment[],
  reservations: readonly Reservation[],
  startsAt: number,
): OpenTurn | undefined {
  const { block } = latest;
  const assignment = assignments.find(({ id }) => id === block.assignmentId);
  if (
    block.endedByEdit ||
    assignment === undefined ||
    block.source === null ||
    reservationEndedTurn(reservations, block.startsAt, startsAt)
  ) {
    return undefined;
  }
  const member = findBlockMember(assignment, block.source);
  const source =
    member === undefined
      ? undefined
      : memberSource(assignment, member, block.id);
  if (source === undefined || findUnschedulableReason(source) !== null) {
    return undefined;
  }
  const size = turnSize(block.size, latest);
  return size.accumulated < size.target
    ? { assignmentId: assignment.id, source, size }
    : undefined;
}

/** Names the member a block records, as its source columns persist it. */
export function toBlockSource(source: ScheduleSource): BlockSource {
  return source.kind === "media_item"
    ? { kind: "media_item", mediaItemId: source.media.id }
    : {
        kind: "collection",
        mediaCollectionId: source.mediaCollectionId,
        playbackMode: source.playbackMode,
      };
}
