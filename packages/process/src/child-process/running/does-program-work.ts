import type { ProcessSpawner } from "../contracts.js";

import { runChildProcess } from "./run-child-process.js";
import { withinBudget } from "./within-budget.js";

/** Printing a version takes a moment, unless the drive holding it is very busy. */
const VERSION_TIMEOUT_MS = 30_000;

/**
 * What the log says of a program that does not work, before the failure that
 * made kraziTV ask. That failure alone would point at the file, and a drive too
 * busy to answer in time would pass for a damaged program.
 */
export const DOES_NOT_WORK = `it does not work at all: asked for its version, it gave none within ${VERSION_TIMEOUT_MS / 1_000} seconds`;

/**
 * Whether a program can still say which one it is. Ask only after it failed on a
 * file, to tell a file it cannot get through from a program that could get
 * through none: one that is missing, cut off, built for another processor, or
 * another program altogether ends in any way at all, so its exit says nothing.
 * One that does not answer in time does not work either, even if it did a moment
 * ago: a wrong no only delays the checks, and a wrong yes would count against the
 * file. So `spawner` must not make it wait for a busy drive.
 * `signal` must not have aborted already; the answer means nothing once it has.
 */
export async function doesProgramWork(
  /** What it calls itself before `version`, such as `ffmpeg`. */
  name: string,
  command: string,
  spawner: ProcessSpawner,
  signal: AbortSignal,
): Promise<boolean> {
  return withinBudget(VERSION_TIMEOUT_MS, signal, async (stop) => {
    try {
      const { exit, stdout } = await runChildProcess(
        spawner,
        { command, args: ["-version"] },
        stop,
      );
      return (
        exit.code === 0 &&
        // On any line, since a wrapper script may say something first.
        stdout
          .toString("latin1")
          .split("\n")
          .some((line) => line.startsWith(`${name} version `))
      );
    } catch {
      return false;
    }
  });
}
