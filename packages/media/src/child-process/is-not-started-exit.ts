import type { ProcessExit } from "@krazitv/process";

/**
 * What a program that starts another, such as `ionice` or a shell, exits with
 * when it cannot, and the system's loader when a library is missing. FFmpeg and
 * ffprobe themselves end with neither.
 */
const NOT_STARTED_CODES: readonly (number | null)[] = [126, 127];

/** Tells a program that never got going from one that failed on its file. */
export function isNotStartedExit({ code }: ProcessExit): boolean {
  return NOT_STARTED_CODES.includes(code);
}
