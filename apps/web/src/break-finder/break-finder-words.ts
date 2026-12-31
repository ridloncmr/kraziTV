import { displayCount } from "../controls/formatting/display-count.js";
import {
  displayClockTime,
  displayTime,
  isSameDay,
} from "../controls/formatting/display-time.js";
import { filesWords } from "../controls/formatting/files-words.js";
import { ApiError } from "../http/api-error.js";
import type {
  BreakFileList,
  BreakScanStatus,
  CheckedFilter,
  ListedBreakFile,
} from "../http/contracts/break-scan.js";
import type { FileAction } from "./lists/file-row.js";
import { filesLeft } from "./overview/files-left.js";

// Every word Break Finder shows. "Scan" on screen always means reading media
// folders in Media Library, so here it names only that.

export const PAUSE_LABEL = "Pause";
export const RESUME_LABEL = "Resume";
export const PROGRESS_LABEL = "Files checked";
export const WHAT_TO_EXPECT =
  "This can take days for a large library and keeps your processor busy. Faster computers finish sooner, and your channels keep playing.";

export const NOTHING_CAN_BE_CHECKED = "Nothing can be checked right now";

/** Why the files in line are not being checked, whatever else holds them up. */
export const CANNOT_USE_FFMPEG =
  "kraziTV can't use FFmpeg, the program it checks files with. It may be missing or damaged. Files stay in line until it works. The server log says what went wrong.";

/** What is wrong with files whose drive is unplugged, or that are gone. */
export const CANNOT_BE_REACHED = "can't be found or read right now";

/** What has kraziTV check files by itself, while it has none to check. */
export const HOW_CHECKING_STARTS =
  "Add commercials to a channel and its shows are checked.";

export const LISTS_LABEL = "Files";
export const SEARCH_LABEL = "Find a file";
export const SEARCH_PLACEHOLDER = "Title or path";
export const FILTER_LABEL = "Show";

/** What a file's name does, as its tooltip. */
export const OPEN_HINT = "See and correct this file's breaks";

/** What the checked files can be narrowed to; the empty value is all of them. */
export const CHECKED_FILTERS: readonly {
  value: CheckedFilter | "";
  label: string;
}[] = [
  { value: "", label: "All checked files" },
  { value: "has_breaks", label: "Has breaks" },
  { value: "none_found", label: "None found" },
  { value: "uses_chapter_marks", label: "Uses chapter marks" },
  { value: "edited", label: "Edited by you" },
];

/** Each list's columns, in the order `FileRow` fills them. */
export const COLUMNS: Record<BreakFileList, readonly string[]> = {
  checking: ["Name", "Time so far"],
  up_next: ["Name", "Next airs", "Action"],
  checked: ["Name", "Breaks", "Checked", "Action"],
  failed: ["Name", "Why", "Action"],
};

export const FILE_CHANGED_NOTE = "File changed; check your breaks";

const REPLACED =
  "This file was replaced since the last media scan. Scan its folder in Media Library, and kraziTV checks it then.";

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
    case "measuring_loudness": {
      const doing =
        status.state === "running"
          ? "Looking for breaks"
          : "Measuring how loud commercials and other clips are";
      const title = status.cannotUseFfmpeg ? NOTHING_CAN_BE_CHECKED : doing;
      // With only clips left, a count of shows and movies would tell nothing.
      if (filesLeft(status) === 0) return { title };
      return {
        title,
        detail: `${displayCount(status.counts.checked)} of ${filesWords(status.totalCount)} checked`,
      };
    }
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
        return { title: NOTHING_CAN_BE_CHECKED, detail: checked };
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
 * and what has them checked. While paused, that also takes **Resume**, except
 * for a file asked for by itself.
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
          `${filesWords(forFile)} ${CANNOT_BE_REACHED}. kraziTV checks ${them} ${isPaused ? `once ${theyAre} back and you resume` : `when ${theyAre} back`}.`,
        ]
      : []),
    ...(isPaused && forRetry + forFile > 0
      ? [
          "A file you ask to have checked by itself doesn't wait until you resume.",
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

/** Names a tab with how many files its whole list holds. */
export function tabLabel(
  list: BreakFileList,
  counts: BreakScanStatus["counts"],
): string {
  switch (list) {
    case "checking":
      return `Checking now (${displayCount(counts.checking)})`;
    case "up_next":
      return `Up next (${displayCount(counts.upNext)})`;
    case "checked":
      return `Checked (${displayCount(counts.checked)})`;
    case "failed":
      return `Couldn't be checked (${displayCount(counts.failed)})`;
  }
}

/**
 * Says what a list leaves out that the owner may look for in it, such as a file
 * just seen to fail, and what a pause means for its buttons. Files that wait
 * are never in line, and one that failed once is not yet a failed one.
 */
export function listNotes(
  list: BreakFileList,
  { state, waiting }: BreakScanStatus,
): string[] {
  const { forRetry, forFile } = waiting;
  const away = forRetry + forFile;
  if (list === "failed" && forRetry > 0)
    return [
      `${filesWords(forRetry)} failed once and will be tried again. ${forRetry === 1 ? "It is" : "They are"} listed here only if that fails too.`,
    ];
  if (list !== "up_next") return [];
  return [
    ...(state === "paused"
      ? [
          "While paused, only files you ask for one at a time are checked, such as with Check now.",
        ]
      : []),
    ...(away > 0
      ? [
          `${filesWords(away)} can't be checked yet, so ${away === 1 ? "it isn't" : "they aren't"} in line. The top of this window says why.`,
        ]
      : []),
  ];
}

/** Says why a list shows no file. */
export function emptyWords(
  list: BreakFileList,
  filter: CheckedFilter | null,
  isSearching: boolean,
): string {
  if (isSearching) return "No files here match this search.";
  switch (filter) {
    case "has_breaks":
      return "No checked file has breaks yet.";
    case "none_found":
      return "No checked file is without breaks.";
    case "uses_chapter_marks":
      return "No files use their chapter marks as breaks.";
    case "edited":
      return "You haven't changed any file's breaks.";
    case null:
  }
  switch (list) {
    case "checking":
      return "No file is being checked right now.";
    case "up_next":
      return "No files are in line to be checked.";
    case "checked":
      return "No files have been checked yet.";
    case "failed":
      return "Nothing here. Files that can't be checked are listed with the reason.";
  }
}

/** Names what a row's button does. */
export function actionLabel(how: FileAction): string {
  switch (how) {
    case "next":
      return "Check next";
    case "now":
      return "Check now";
    case "again":
      return "Check again";
    case "retry":
      return "Try again";
  }
}

/**
 * Says what asking for a file did. A file asked for by itself is checked even
 * while paused. One that only moved may have been asked for that way before, so
 * nothing is said of when its turn comes.
 */
export function askedWords(
  title: string,
  how: FileAction,
  isPaused: boolean,
): string {
  if (how === "next") return `“${title}” moved up in line.`;
  return `“${title}” will be checked as soon as kraziTV can${isPaused ? ", while the rest stay paused" : ""}.`;
}

/**
 * Says what became of a file whose row was out of date when its button was
 * pressed, or nothing when the request failed for another reason.
 */
export function staleRowWords(
  error: Error | undefined,
  title: string,
): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  switch (error.code) {
    case "break_check_not_waiting":
      return `“${title}” is no longer in line. It may be being checked already, or done.`;
    case "media_item_not_found":
      return `“${title}” is no longer in Media Library.`;
    case "media_item_not_show":
      return `“${title}” is no longer a show or movie, so it isn't checked for breaks.`;
    case "media_item_unavailable":
      return `“${title}” couldn't be found or read by the last media scan, so it can't be checked.`;
    default:
      return undefined;
  }
}

/** Says when and where a file next airs. */
export function airingWords(airing: ListedBreakFile["nextAiring"]): string {
  return airing === null
    ? "Not scheduled"
    : `${displayTime(airing.startsAt)} on ${airing.channel.number} · ${airing.channel.name}`;
}

/** Says how many breaks a file has, and whose doing it is when it has none. */
export function breaksWords({
  breakCount,
  noBreaks,
  isChecked,
  isEdited,
}: ListedBreakFile): string {
  if (noBreaks) return "None, as you chose";
  if (breakCount > 0) return displayCount(breakCount);
  return isChecked && !isEdited ? "None found" : "None";
}

/** Says when a file was checked, or that a later try or the first one failed. */
export function checkedWords({
  isChecked,
  finishedAt,
  failureKind,
}: Pick<ListedBreakFile, "isChecked" | "finishedAt" | "failureKind">): string {
  if (finishedAt !== null && failureKind !== null)
    return `Last try failed ${displayTime(finishedAt)}`;
  return isChecked && finishedAt !== null
    ? displayTime(finishedAt)
    : "Not checked";
}

/** Says why a file could not be checked, and what to do where something helps. */
export function failureWords({
  failureKind,
}: Pick<ListedBreakFile, "failureKind">): string {
  switch (failureKind) {
    case "file_changed":
      return REPLACED;
    case "unreadable":
      return "kraziTV isn't allowed to open this file, or its drive failed to read it.";
    case "took_too_long":
      return "Checking this file took too long.";
    default:
      return "kraziTV couldn't get through this file. It may be damaged.";
  }
}

/** Says what else the owner should know of a file, beside its columns. */
export function fileNotes(
  list: BreakFileList,
  { isFileChanged, failureKind, isRequested }: ListedBreakFile,
): string[] {
  if (list !== "checked") return [];
  return [
    ...(isFileChanged ? [FILE_CHANGED_NOTE] : []),
    ...(failureKind === "file_changed" ? [REPLACED] : []),
    // One that could be checked would be in line instead.
    ...(isRequested && failureKind !== "file_changed"
      ? [
          "You asked for a check. It starts once the file can be found and read.",
        ]
      : []),
  ];
}

/** Writes a count with its unit, in the plural unless it is one. */
function counted(count: number, unit: string): string {
  return `${displayCount(count)} ${unit}${count === 1 ? "" : "s"}`;
}
