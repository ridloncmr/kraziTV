import { displayCount } from "../controls/formatting/display-count.js";
import { fileName } from "../controls/formatting/file-name.js";
import type { BreakScanStatus } from "../http/contracts/break-scan.js";
import type { MediaRoot } from "../http/contracts/media.js";
import {
  waitingCount,
  waitingFilesLabel,
} from "../quick-look/waiting-files.js";
import type { TrayReminderWords, TrayStatusWords } from "./contracts.js";

/**
 * Reminder 1, TMDB isn't set up (spec 0006). Its title, sentence, and
 * button carry over from the TMDB balloon unchanged; Gregg's quip is new.
 */
export const TMDB_REMINDER_WORDS: TrayReminderWords = {
  title: "TMDB isn't set up",
  sentence:
    "kraziTV can only read titles from file names. Set up TMDB to look up series, episodes, and movies.",
  quip: "Right now I'm reading titles off file names. Nobody should live like this.",
  action: "Set up TMDB",
};

/**
 * Reminder 2, Files not looked up (spec 0006): how many files no lookup has
 * searched for yet, its title and sentence worded for one file or several.
 * The button keeps the spec's one name, **Look them up**, whatever the
 * count, so the wiki and any advice name one action.
 */
export function filesNotLookedUpWords(count: number): TrayReminderWords {
  const one = count === 1;
  return {
    title: one
      ? "1 file hasn't been looked up on TMDB"
      : `${displayCount(count)} files haven't been looked up on TMDB`,
    sentence: one
      ? "Look it up so kraziTV can name its show and suggest collections."
      : "Look them up so kraziTV can name their shows and suggest collections.",
    quip: "Paperwork doesn't file itself. I've checked.",
    action: "Look them up",
  };
}

/**
 * Reminder 3, Collections ready (spec 0006): the recommendations still to
 * decide, series counted as shows and franchises as movie series, leaving
 * out a kind with none; "series" reads the same for one or several.
 */
export function collectionsReadyWords(
  shows: number,
  movieSeries: number,
): TrayReminderWords {
  const found = [
    shows > 0 && `${displayCount(shows)} ${shows === 1 ? "show" : "shows"}`,
    movieSeries > 0 && `${displayCount(movieSeries)} movie series`,
  ].filter(Boolean);
  return {
    title: `kraziTV found ${found.join(" and ")}`,
    sentence:
      shows + movieSeries === 1
        ? "Make it into a collection, then put it on a channel."
        : "Make them into collections, then put them on a channel.",
    quip: "I sorted your whole library. No, nobody thanked me either.",
    action: "Make collections",
  };
}

/**
 * Reminder 4, New files found (spec 0013 of the MVP): the files waiting on
 * `roots`, and where. Up to two folders are named; more, or two of the same
 * name, are counted. The button keeps the one name Media Library's menu uses.
 */
export function newFilesFoundWords(
  roots: readonly MediaRoot[],
): TrayReminderWords {
  const waiting = { newCount: 0, changedCount: 0 };
  for (const { newFiles } of roots) {
    waiting.newCount += newFiles?.newCount ?? 0;
    waiting.changedCount += newFiles?.changedCount ?? 0;
  }
  // A root that is a whole drive has no folder name, so its path stands.
  const names = new Set(roots.map(({ path }) => fileName(path) || path));
  const where =
    names.size === roots.length && roots.length <= 2
      ? [...names].join(" and ")
      : `${displayCount(roots.length)} folders`;
  const one = waitingCount(waiting) === 1;
  return {
    title: `${waitingFilesLabel(waiting)} found`,
    sentence: `${one ? "It was" : "They were"} added to ${
      waiting.changedCount > 0 ? "or changed in " : ""
    }${where} since your last scan. kraziTV will read only ${
      one ? "this one" : "these"
    }.`,
    quip: "More paperwork. It was only a matter of time.",
    action: "Scan new files",
  };
}

/**
 * Reminder 5, Looking for breaks (breaks and branding spec 0001): answers an
 * owner who has just scanned and sees kraziTV busy with their files again.
 */
export const LOOKING_FOR_BREAKS_WORDS: TrayReminderWords = {
  title: "Looking for breaks in your shows",
  sentence:
    "Your media is already scanned. Now kraziTV is finding places for commercials inside each show. It runs in the background, can take days for a large library, and keeps your processor busy.",
  quip: "Yes, you already scanned. That was the filing. This is the reading.",
  action: "Open Break Finder",
};

/**
 * Reminder 6, Shows not checked for breaks (breaks and branding spec 0001):
 * what a pause leaves undone. The channel is named only when it is the one
 * channel with commercials.
 */
export function breaksPausedWords({
  count,
  channelNumber,
}: BreakScanStatus["uncheckedShows"]): TrayReminderWords {
  const channels =
    channelNumber === null ? "some channels" : `channel ${channelNumber}`;
  return {
    title:
      count === 1
        ? "1 show hasn't been checked for breaks"
        : `${displayCount(count)} shows haven't been checked for breaks`,
    sentence: `You paused this, not your media scan. Until it finishes, ${channels} may play commercials only between shows.`,
    quip: "I stopped when you said stop. The pile did not.",
    action: "Resume",
  };
}

/**
 * The tray's status while lookups run (spec 0006, Lookups running): files
 * looked up so far of every file the running jobs look up, counted as the
 * rest of the app counts.
 */
export function lookupsRunningWords(
  done: number,
  total: number,
): TrayStatusWords {
  return {
    title: `Looking up files on TMDB: ${displayCount(done)} of ${displayCount(total)}`,
    sentence:
      "kraziTV is looking your files up on TMDB. Keep working; the tray will tell you when it's done.",
    quip: "It's being processed. Everything is always being processed.",
  };
}

/**
 * Collections ready's fourth answer (decision 24, amended): the button, the
 * label of the number field beside it, the words after the field, and the
 * refusal for a number outside 1 to 99 or not whole.
 */
export const REMIND_AFTER_NEW_WORDS = {
  action: "Remind me after",
  field: "New ones to wait for",
  unit: "new ones",
  refusal: "Enter a whole number from 1 to 99.",
};

/** The words every balloon shares: its answers beside the main action, and Gregg's name. */
export const BALLOON_WORDS = {
  later: "Remind me later",
  never: "Don't remind me",
  close: "Close",
  /** The name the drawing beside the title carries for assistive technology. */
  assistant: "Gregg",
};
