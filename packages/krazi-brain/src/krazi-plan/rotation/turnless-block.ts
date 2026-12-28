import type { GeneratedBlock, RotationCheckpoint } from "../contracts.js";

/**
 * Builds a block that takes no rotation turn, for programs that air in place
 * of the channel's shows. It carries the rotation state as it stands
 * unchanged, and generation after it resumes from that state rather than
 * advancing it. It records the round it falls in, the active context's current
 * one or the first before any has formed, and how many turns that round has
 * served.
 */
export function turnlessBlock(
  id: string,
  startsAt: number,
  state: RotationCheckpoint,
): GeneratedBlock {
  const round = state.contexts[state.activeContext];
  return {
    id,
    assignmentId: null,
    reservationId: null,
    source: null,
    roundNumber: Math.max(round?.roundNumber ?? 0, 1),
    turnIndex: round?.served.length ?? 0,
    startsAt,
    size: null,
    marathon: false,
    winningRuleId: null,
    settingOrigins: { ordinary: "assignment", marathon: "disabled" },
    endedByEdit: false,
    checkpoint: state,
  };
}

/**
 * Whether a block took a rotation turn, so its checkpoint is from before that
 * turn. A block whose assignment was deleted still did.
 */
export function tookTurn(block: GeneratedBlock): boolean {
  return block.reservationId === null && block.isInfomercialWindow !== true;
}
