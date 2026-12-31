import type { ProcessExit } from "../contracts.js";
import { summarizeStderr } from "./stderr-summary.js";

/**
 * Says how a child failed, with its last meaningful diagnostic line, or
 * undefined for a clean exit. The text holds raw stderr, so the error that
 * carries it must sanitize and bound it.
 */
export function describeFailedExit(
  program: string,
  exit: ProcessExit,
  stderrTail: Buffer,
  /** Values, such as a media path, kept out of the text. */
  redactions: readonly string[] = [],
): string | undefined {
  if (exit.signal === null && exit.code === 0) return undefined;
  const message =
    exit.signal === null
      ? `${program} exited with code ${exit.code}`
      : `${program} was terminated by ${exit.signal}`;
  const summary = summarizeStderr(stderrTail, redactions);
  return summary === undefined ? message : `${message}: ${summary}`;
}
