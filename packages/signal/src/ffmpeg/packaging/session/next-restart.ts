import type { DurationMs } from "../../../runtime/clock.js";
import { isCrash } from "./packaging-errors.js";
import type { ProcessBinding } from "./process-binding.js";

/**
 * How long a process must air for its crash to count as a new one. A restart
 * begins where the crashed process's output ended, so one that crashes at the
 * same spot of its file airs next to nothing, however far in that spot is.
 */
const NEW_CRASH_MS: DurationMs = 10_000;

/** How often in a row a process may be started again without airing that long. */
const MAX_RESTARTS_IN_A_ROW = 2;

/**
 * Which restart in a row would follow a process that ended on the air, or none
 * when it did not crash, or keeps crashing where it did before. There is no
 * limit on restarts that air, so a long program outlives any number of random
 * crashes, while a file that always crashes at one spot soon gets its card
 * (ADR 0020).
 */
export function nextRestart(
  ended: Pick<ProcessBinding, "restartsInARow" | "airedMs">,
  error: unknown,
): number | undefined {
  if (!isCrash(error)) return undefined;
  const inARow = ended.airedMs >= NEW_CRASH_MS ? 0 : ended.restartsInARow;
  return inARow < MAX_RESTARTS_IN_A_ROW ? inARow + 1 : undefined;
}
