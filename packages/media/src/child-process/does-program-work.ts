import type { ProcessSpawner } from "@krazitv/process";

import { runChildProcess } from "./run-child-process.js";
import { withinBudget } from "./within-budget.js";

/** Printing a version takes a moment, unless the drive holding it is very busy. */
const VERSION_TIMEOUT_MS = 30_000;

/**
 * Whether a program can still say which one it is. Ask only after it failed on a
 * file, to tell a file it cannot get through from a program that could get
 * through none: one that is missing, cut off, built for another processor, or
 * another program altogether ends in any way at all, so its exit says nothing.
 * `signal` must not have aborted already; the answer means nothing once it has.
 */
export async function doesProgramWork(
  name: "ffmpeg" | "ffprobe",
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
