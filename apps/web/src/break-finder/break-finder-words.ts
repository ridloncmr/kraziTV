import { displayCount } from "../controls/formatting/display-count.js";
import {
  displayClockTime,
  displayTime,
  isSameDay,
} from "../controls/formatting/display-time.js";
import type { BreakScanStatus } from "../http/contracts/break-scan.js";
import { filesLeft } from "./files-left.js";

// Every word Break Finder shows. "Scan" on screen always means reading media
// folders in Media Library, so here it names only that.

export const PAUSE_LABEL = "Pause";
export const RESUME_LABEL = "Resume";
export const PROGRESS_LABEL = "Files checked";
export const WHAT_TO_EXPECT =
  "This can take days for a large library and keeps your processor busy. Faster computers finish sooner, and your channels keep playing.";

/**
 * Names what is happening, and how far it is where that says something. They
 * are apart so a screen reader hears the title change and never each count.
 */
export function stateWords(
  status: BreakScanStatus,
  now: Date,
): { title: string; detail?: string } {
  const checked = `${filesWords(status.counts.checked)} checked`;
  switch (status.state) {
    case "running":
      return {
        title: "Looking for breaks",
        detail: `${displayCount(status.counts.checked)} of ${filesWords(status.totalCount)} checked`,
      };
    case "waiting_for_media_scan":
      return { title: "Waiting for a media scan to finish" };
    case "paused": {
      const left = filesLeft(status);
      // "0 files left" would sound finished above files that wait.
      return {
        title: "Paused",
        detail: left > 0 ? `${filesWords(left)} left` : checked,
      };
    }
    case "caught_up":
      if (status.waiting.forRetry + status.waiting.forFile > 0)
        return { title: "Nothing can be checked right now", detail: checked };
      return {
        title: "All caught up",
        detail:
          status.lastFinishedAt === null
            ? checked
            : `${checked}, last one ${lastOneWords(status.lastFinishedAt, now)}`,
      };
    case "nothing_to_check":
      return { title: "Nothing to check yet." };
  }
}

/**
 * Says how many files wait for something other than their turn, by what it is,
 * and what has them checked. While paused, that also takes **Resume**.
 */
export function waitingWords({ state, waiting }: BreakScanStatus): string[] {
  const { forRetry, forFile } = waiting;
  const isPaused = state === "paused";
  const [them, theyAre] = forFile === 1 ? ["it", "it's"] : ["them", "they're"];
  return [
    ...(forRetry > 0
      ? [
          `${filesWords(forRetry)} couldn't be checked the first time and will be tried again ${isPaused ? "after you resume" : "later"}.`,
        ]
      : []),
    ...(forFile > 0
      ? [
          `${filesWords(forFile)} can't be found or read right now. kraziTV checks ${them} ${isPaused ? `once ${theyAre} back and you resume` : `when ${theyAre} back`}.`,
        ]
      : []),
  ];
}

/**
 * Says how long is left, always as an estimate. A paused clock stands still,
 * so its times start at **Resume**, and it is not working any out. Zero for the
 * next 24 hours also means that no channel is waiting for breaks, so it gets
 * no sentence.
 */
export function estimateWords(status: BreakScanStatus): string[] {
  const { allMsLeft, nextDayMsLeft } = status;
  const isPaused = status.state === "paused";
  if (allMsLeft === null)
    return isPaused ? [] : ["Working out how long this will take…"];
  const ready = (ms: number) =>
    `ready in about ${roundedTime(ms)}${isPaused ? " once you resume" : ""}`;
  return [
    ...(nextDayMsLeft
      ? [`Next 24 hours of shows ${ready(nextDayMsLeft)}`]
      : []),
    `Everything ${ready(allMsLeft)}`,
  ];
}

/** Rounds coarser the longer it is, since the estimate itself is rough. */
function roundedTime(ms: number): string {
  const minutes = ms / 60_000;
  if (minutes < 9.5) return counted(Math.max(1, Math.round(minutes)), "minute");
  if (minutes < 57.5) return counted(Math.round(minutes / 5) * 5, "minute");
  const hours = minutes / 60;
  if (hours < 23.5) return counted(Math.round(hours), "hour");
  return counted(Math.round(hours / 24), "day");
}

/** Says when the last file finished, naming the date only when it was not today. */
function lastOneWords(finishedAt: string, now: Date): string {
  return isSameDay(finishedAt, now.toISOString())
    ? `today at ${displayClockTime(finishedAt)}`
    : `on ${displayTime(finishedAt)}`;
}

/** Counts files, such as `1 file` or `12,455 files`. */
function filesWords(count: number): string {
  return counted(count, "file");
}

/** Writes a count with its unit, in the plural unless it is one. */
function counted(count: number, unit: string): string {
  return `${displayCount(count)} ${unit}${count === 1 ? "" : "s"}`;
}
