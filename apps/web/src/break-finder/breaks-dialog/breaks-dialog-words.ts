import { displayCount } from "../../controls/formatting/display-count.js";
import type {
  BreakEdit,
  BreakPoint,
  ItemBreaks,
} from "../../http/contracts/break-scan.js";
import {
  CANNOT_BE_REACHED,
  CANNOT_USE_FFMPEG,
  checkedWords,
  failureWords,
  NOTHING_CAN_BE_CHECKED,
} from "../break-finder-words.js";
import { breakTime } from "./break-time.js";

// Every word the Breaks… dialog shows that Break Finder does not. "Scan" on
// screen always means reading media folders in Media Library, never a check.

export const DIALOG_TITLE = "Breaks";
export const LOOKING = "Looking for breaks";
export const LEAVING = {
  close: "Closing as soon as your changes are saved.",
  step: "Going on as soon as your changes are saved.",
};
export const LEAVE_NOW_HINT =
  "Press again to leave now. If a change then can't be saved, it is lost and nothing tells you.";
export const POSITION_LABEL = "Preview position";
export const TIMELINE_LABEL = "Breaks in this file";
export const PLAY_FROM_HERE = "Play from here";
export const GETTING_READY = "Getting this part ready to play…";
export const NO_PICTURE = "No picture to show here";
export const CANNOT_PLAY =
  "This part of the file couldn't be played. Try another place, or check that the file can still be read.";
export const ADD_HERE = "Add break here";
export const ADD_AT_TIME = "Add at time…";
export const CROWDING_NOTE =
  "A break you add takes the place of any that kraziTV or a chapter mark put within a minute of it.";
export const NO_LENGTH =
  "kraziTV couldn't read how long this file is, so its breaks can't be shown or changed. Scan its folder in Media Library to try again.";
export const KEEP_WHOLE_LABEL = "No breaks in this file";
export const KEEP_WHOLE_HINT =
  "Commercials play only before and after it. Your own breaks are kept in case you change your mind.";
export const UNDO_LABEL = "Undo my changes…";
export const UNDO_WARNING =
  "This removes every break you added or moved, brings back the ones you removed, and lets the file have breaks again. It can't be undone.";
export const TIME_LABEL = "Time in the file";
export const TIME_HINT = "Such as 12:34, 1:02:34, or 12:34.5.";
export const COLUMNS = ["Time", "From", "Just before and after", "Action"];

/** What a break's buttons do; each also names its time to a screen reader. */
export const BREAK_ACTIONS = {
  play: "Play this break",
  retime: "Change time…",
  remove: "Remove",
  accept: "Use this break",
} as const;

/** Says where a break came from. */
export function originWords(origin: BreakPoint["origin"]): string {
  switch (origin) {
    case "found":
      return "Found";
    case "chapter":
      return "Chapter";
    case "owner":
      return "Yours";
  }
}

/** Names a break on the timeline, where only its place and look say what it is. */
export function breakName({ instantMs, origin, trust }: BreakPoint): string {
  return trust === "possible"
    ? `Possible break at ${breakTime(instantMs)}`
    : `Break at ${breakTime(instantMs)}, ${originWords(origin)}`;
}

/** Offers the breaks kraziTV is unsure of, and says how many there are. */
export function possibleLabel(count: number): string {
  return `Show possible breaks (${displayCount(count)})`;
}

/**
 * Says how a file asked for here, or in line anyway, is getting on. One in line
 * may be held up by a pause, which nothing here knows, so only one the owner
 * asked for by itself is promised a start.
 */
export function requestWords(
  request: ItemBreaks["request"],
  isLooking: boolean,
): string | undefined {
  if (request === "checking")
    return "kraziTV is going through this file. You can close this; it goes on by itself.";
  if (isLooking)
    return "It starts as soon as kraziTV has room for it and no media scan is running. You can close this; it goes on by itself.";
  if (request === "waiting") return "This file is in line to be checked.";
  return undefined;
}

/**
 * Says what a waiting file waits for beside its turn, or nothing when that is
 * all. The file itself comes first, since FFmpeg is not tried on one that is not
 * there. One the last media scan did not find comes back only through another,
 * and asking for it is refused; asking again tries any other at once.
 */
export function heldUpWords({
  request,
  isAvailable,
  isOutOfReach,
  cannotUseFfmpeg,
}: ItemBreaks): { title: string; detail: string } | undefined {
  if (request !== "waiting") return undefined;
  if (!isAvailable)
    return {
      title: "The last media scan couldn't find or read this file",
      detail:
        "Once it's there and can be read, choose Scan on its media root in Media Library. It can be checked after that.",
    };
  if (isOutOfReach)
    return {
      title: `This file ${CANNOT_BE_REACHED}`,
      detail:
        "It waits until it's back. If its drive is unplugged, plug it back in.",
    };
  if (cannotUseFfmpeg)
    return { title: NOTHING_CAN_BE_CHECKED, detail: CANNOT_USE_FFMPEG };
  return undefined;
}

/** Says what is known of a file no check is under way of, a failed one first. */
export function resultWords(breaks: ItemBreaks): string {
  const { failureKind, isChecked, usesChapterMarks, breakPoints } = breaks;
  if (failureKind !== null)
    return [
      `${checkedWords(breaks)}.`,
      failureWords(breaks),
      // Possible ones are not listed until asked for.
      ...(breakPoints.some(({ trust }) => trust === "trusted")
        ? ["The breaks below are the ones it had before."]
        : []),
    ].join(" ");
  if (isChecked) return `Checked ${checkedWords(breaks)}.`;
  if (usesChapterMarks)
    return "This file has enough chapter marks of its own, so they are its breaks and kraziTV hasn't checked it.";
  return "kraziTV hasn't checked this file yet.";
}

/** Says why no break is listed. */
export function noBreaksWords(
  { noBreaks, isChecked, isEdited }: ItemBreaks,
  possibleCount: number,
): string {
  if (noBreaks) return "This file plays whole, as you chose.";
  if (possibleCount > 0)
    return "No breaks are in use. Show the possible ones to look for a good place.";
  if (isEdited)
    return "No breaks are left in this file. You can add one, or undo your changes.";
  return isChecked
    ? "No breaks were found. You can add your own."
    : "No breaks yet. Have the file checked, or add your own.";
}

/** Says what an edit did, once it is stored. */
export function editedWords(edit: BreakEdit): string {
  switch (edit.kind) {
    case "add":
      return `Added a break at ${breakTime(edit.instantMs)}.`;
    case "move":
      return `Moved the break from ${breakTime(edit.fromMs)} to ${breakTime(edit.toMs)}.`;
    case "remove":
      return `Removed the break at ${breakTime(edit.instantMs)}.`;
    case "keep_whole":
      return edit.keepWhole
        ? "This file now plays whole."
        : "This file can have breaks again.";
    case "undo_all":
      return "Your changes are undone.";
  }
}

/** Says which edit was not stored; why follows it. */
export function notEditedWords(edit: BreakEdit): string {
  switch (edit.kind) {
    case "add":
      return `The break at ${breakTime(edit.instantMs)} wasn't added.`;
    case "move":
      return `The break at ${breakTime(edit.fromMs)} wasn't moved to ${breakTime(edit.toMs)}.`;
    case "remove":
      return `The break at ${breakTime(edit.instantMs)} wasn't removed.`;
    case "keep_whole":
      return edit.keepWhole
        ? "This file wasn't set to play whole."
        : "This file wasn't set to have breaks again.";
    case "undo_all":
      return "Your changes weren't undone.";
  }
}

/** Why a break is not moved that a check or another browser took away meanwhile. */
export const BREAK_GONE = "It is no longer in this file.";

/** Says why a typed time cannot be used, or nothing when it can. */
export function timeProblem(
  ms: number | undefined,
  durationMs: number,
): string | undefined {
  if (ms === undefined) return "Type a time such as 12:34 or 1:02:34.";
  // The file has no picture left at its very end.
  if (ms >= durationMs)
    return `Type a time before the end of the file, which is at ${breakTime(durationMs)}.`;
  return undefined;
}
