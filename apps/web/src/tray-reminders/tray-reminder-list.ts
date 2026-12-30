import { filesLeft } from "../break-finder/overview/files-left.js";
import type { BreakScanStatus } from "../http/contracts/break-scan.js";
import type { Recommendation } from "../http/contracts/collections.js";
import type { MediaRoot } from "../http/contracts/media.js";
import type { TmdbKeyStatus } from "../http/contracts/metadata.js";
import { waitingCount } from "../quick-look/waiting-files.js";
import { anyRootJobRunning, isScanRunning } from "../scan-jobs/scan-running.js";
import type { TrayReminder, TrayStatusWords } from "./contracts.js";
import {
  breaksPausedWords,
  collectionsReadyWords,
  filesNotLookedUpWords,
  LOOKING_FOR_BREAKS_WORDS,
  lookupsRunningWords,
  newFilesFoundWords,
  TMDB_REMINDER_WORDS,
} from "./tray-reminder-words.js";

/**
 * How many files are left to look up once the library has settled: a key
 * is set, no scan or lookup runs, and every root's never-looked-up files
 * that a lookup would search for are summed over the enabled roots. Failed
 * lookups are left out, so a rejected key or a TMDB outage does not nag.
 * Undefined while unsettled or while a read has not answered, so reminders
 * 2 and 3 never act on a guess; the shell reads recommendations only while
 * this is 0.
 */
export function filesLeftToLookUp(
  tmdbKey: TmdbKeyStatus | undefined,
  mediaRoots: readonly MediaRoot[] | undefined,
): number | undefined {
  if (tmdbKey?.configured !== true || mediaRoots === undefined) return;
  if (anyRootJobRunning(mediaRoots)) return;
  return mediaRoots
    .filter((root) => root.enabled)
    .reduce((sum, root) => sum + root.matchCounts.notLookedUp, 0);
}

/**
 * Whether shows or movies are being checked or in line, and the owner has not
 * paused it. Measuring clips alone is no news: nobody waits for it.
 */
function hasFilesToCheck(breakScan: BreakScanStatus): boolean {
  return (
    filesLeft(breakScan) > 0 &&
    (breakScan.state === "running" ||
      breakScan.state === "measuring_loudness" ||
      breakScan.state === "waiting_for_media_scan")
  );
}

/**
 * Whether kraziTV is going to look for breaks by itself but has not started
 * since the server did: it waits for a media scan, for files the owner asked
 * for, or for clips to be measured. The news of the first start needs another
 * read then. It is not about to start while FFmpeg cannot be, which may last for
 * days.
 */
export function willStartUnasked(
  breakScan: BreakScanStatus | undefined,
): boolean {
  return (
    breakScan !== undefined &&
    !breakScan.hasStartedUnasked &&
    !breakScan.cannotUseFfmpeg &&
    breakScan.uncheckedShows.count > 0 &&
    hasFilesToCheck(breakScan)
  );
}

/** The enabled roots with files waiting for a scan. */
function rootsWaiting(mediaRoots: readonly MediaRoot[]): MediaRoot[] {
  return mediaRoots.filter(
    (root) => root.enabled && waitingCount(root.newFiles) > 0,
  );
}

/**
 * How many files wait on each enabled root, for the stored answer to compare
 * with. A root no look or scan has answered for is left out: the server
 * forgets what a look found when it restarts or the look is turned off, and a
 * 0 from then would make files the owner already answered count as new.
 */
function waitingByRoot(
  mediaRoots: readonly MediaRoot[],
): Record<string, number> {
  return Object.fromEntries(
    mediaRoots.flatMap(({ id, enabled, newFiles }) =>
      enabled && newFiles !== null ? [[id, waitingCount(newFiles)]] : [],
    ),
  );
}

/**
 * The tray reminders in the spec's order (spec 0006, Tray reminders),
 * evaluated from what the shell has read; a read that has not answered yet
 * holds nothing, so no balloon opens on a guess. The TMDB reminder keeps
 * its original storage key, so a choice made before the tray grew reminders
 * still counts. Its icon shows whenever no key is set, as spec 0001 has it,
 * so the setting is never lost; its balloon opens by itself only once there
 * is media to look up. Files not looked up and Collections ready show
 * exactly while they hold. New files found holds only once the reminders
 * before it have settled, so it never opens ahead of one of them, nor just
 * before a lookup one of them started closes it. Collections ready counts only
 * recommendations still to decide, not ones already saved as manual
 * collections. Both count, New files found by root, so each is due again only
 * when it finds more than the fewest seen since the owner last answered it.
 *
 * The two about finding breaks come last, so their balloons also wait until no
 * scan or lookup runs, after which an earlier one may have something to say.
 * Once open, neither is closed by a scan. The first is told once, and is left
 * out while the work is paused: its open balloon would say work goes on that
 * the owner has stopped, and hold back the second.
 */
export function trayReminders({
  tmdbKey,
  mediaRoots,
  recommendations,
  breakScan,
  earlierSettled,
  setUpTmdb,
  lookUpFiles,
  makeCollections,
  scanNewFiles,
  openBreakFinder,
  resumeBreaks,
}: {
  tmdbKey: TmdbKeyStatus | undefined;
  mediaRoots: readonly MediaRoot[] | undefined;
  /**
   * The shell's read, made only while nothing is left to look up, and
   * undefined until the read made for the library's latest settle answers,
   * so an answer from before a lookup is never counted. Ignored while files
   * are left to look up.
   */
  recommendations: readonly Recommendation[] | undefined;
  /** How finding breaks goes, or undefined until that has been read. */
  breakScan: BreakScanStatus | undefined;
  /**
   * Whether every read the first four reminders wait for has answered or
   * failed, and no lookup asked for from the tray is still starting.
   */
  earlierSettled: boolean;
  /** Opens Account Settings on the Set up TMDB task. */
  setUpTmdb: () => void;
  /** Starts the lookup of every root's outstanding files. */
  lookUpFiles: () => void;
  /** Opens Collections on its Discover dialog. */
  makeCollections: () => void;
  /** Starts a new-files scan on each root with files waiting. */
  scanNewFiles: (roots: readonly MediaRoot[]) => void;
  /** Opens Break Finder. */
  openBreakFinder: () => void;
  /** Ends the pause of finding breaks. */
  resumeBreaks: () => void;
}): TrayReminder[] {
  const noKey = tmdbKey?.configured === false;
  const left = filesLeftToLookUp(tmdbKey, mediaRoots);
  const undecided =
    left === 0
      ? (recommendations ?? []).filter(
          (recommendation) => recommendation.decision === null,
        )
      : [];
  const showCount = undecided.filter(
    (recommendation) => recommendation.criterion.kind === "series",
  ).length;
  const notLookedUp = left !== undefined && left > 0;
  const collectionsReady = undecided.length > 0;
  const waiting = rootsWaiting(mediaRoots ?? []);
  const jobRunning = anyRootJobRunning(mediaRoots ?? []);
  const newFilesFound = waiting.length > 0 && !jobRunning;
  const lookingForBreaks =
    breakScan?.hasStartedUnasked === true &&
    !breakScan.cannotUseFfmpeg &&
    hasFilesToCheck(breakScan);
  const uncheckedShows = breakScan?.uncheckedShows ?? {
    count: 0,
    channelNumber: null,
  };
  const breaksPaused =
    breakScan?.state === "paused" && uncheckedShows.count > 0;
  return [
    {
      storageKey: "krazitv.tmdbReminder",
      words: TMDB_REMINDER_WORDS,
      shows: noKey,
      holds: noKey && (mediaRoots?.length ?? 0) > 0,
      act: setUpTmdb,
    },
    {
      storageKey: "krazitv.notLookedUpReminder",
      words: filesNotLookedUpWords(left ?? 0),
      shows: notLookedUp,
      holds: notLookedUp,
      act: lookUpFiles,
    },
    {
      storageKey: "krazitv.collectionsReadyReminder",
      words: collectionsReadyWords(showCount, undecided.length - showCount),
      shows: collectionsReady,
      holds: collectionsReady,
      // Known only from an answered read for a settled library, so the 0
      // reported while files are left or the read is out is never stored.
      count:
        left === 0 && recommendations !== undefined
          ? undecided.length
          : undefined,
      offersAfterNew: true,
      act: makeCollections,
    },
    {
      storageKey: "krazitv.newFilesReminder",
      words: newFilesFoundWords(waiting),
      shows: newFilesFound,
      holds: newFilesFound && earlierSettled,
      count: waitingByRoot(mediaRoots ?? []),
      act: () => scanNewFiles(waiting),
    },
    ...(breakScan?.state === "paused"
      ? []
      : [
          {
            storageKey: "krazitv.lookingForBreaksReminder",
            words: LOOKING_FOR_BREAKS_WORDS,
            shows: lookingForBreaks,
            holds: lookingForBreaks && earlierSettled && !jobRunning,
            once: true as const,
            act: openBreakFinder,
          },
        ]),
    {
      storageKey: "krazitv.breaksPausedReminder",
      words: breaksPausedWords(uncheckedShows),
      shows: breaksPaused,
      holds: breaksPaused && earlierSettled && !jobRunning,
      act: resumeBreaks,
    },
  ];
}

/**
 * The tray's status while lookups run: what every running job has looked
 * up of what it looks up, summed over the roots. A job that has not reached
 * its lookups yet, such as a scan still probing, counts nothing, so the
 * status waits for it; undefined when nothing is being looked up.
 */
export function lookupsRunning(
  mediaRoots: readonly MediaRoot[] | undefined,
): TrayStatusWords | undefined {
  let done = 0;
  let total = 0;
  for (const { scan } of mediaRoots ?? []) {
    if (scan === null || !isScanRunning(scan)) continue;
    done += scan.lookedUpCount;
    total += scan.lookupCount;
  }
  return total === 0 ? undefined : lookupsRunningWords(done, total);
}
