import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { MediaItemRepository } from "../../media-items/persistence/media-item-repository.js";
import type { BreakScanService } from "../break-scan-service.js";
import type {
  BreakScanProgress,
  BreakScanWatcher,
  FileLeft,
} from "../contracts.js";
import { matchesBreaks } from "../persistence/filter-by-breaks.js";
import type {
  BreakScanStatus,
  CheckedFilter,
  FileList,
  FileReport,
  LibrarySurvey,
  ListedFile,
  OverviewState,
} from "./contracts.js";
import { estimateTimeLeft } from "./estimate-time-left.js";
import {
  newestFirst,
  sortIntoLists,
  type SortedFiles,
} from "./sort-into-lists.js";
import { surveyLibrary, updateSurvey } from "./survey-library.js";

const DAY_MS = 24 * 60 * 60_000;
/**
 * How long one reading of the library serves. Everything the checks and the
 * owner do is noticed at once; this is for what only time or another program
 * changes, such as what airs next or whether TMDB says a file is a movie.
 */
const SURVEY_LIFETIME_MS = 60_000;

interface BreakScanOverviewOptions {
  db: Kysely<DatabaseSchema>;
  breakScans: Pick<
    BreakScanService,
    "watch" | "progress" | "channelsWithCommercials" | "filesLeft"
  >;
  mediaItems: Pick<MediaItemRepository, "listByIds" | "findIdsMatching">;
  now: () => number;
}

/** Which rows of which list to read. */
interface FileListQuery {
  list: FileList;
  /** Narrows the checked files, and only those. */
  filter?: CheckedFilter | undefined;
  search: string;
  limit: number;
  offset: number;
}

/**
 * Reports on the whole library's checks for breaks. Which files have enough
 * chapter marks can only be worked out file by file, which takes too long for
 * something read every second, so the library is read once and kept, and only
 * files that changed are read again. Nothing is read while nobody asks.
 */
export class BreakScanOverview implements BreakScanWatcher {
  readonly #options: BreakScanOverviewOptions;
  /** The library as last read, or being read; reads at the same time share it. */
  #survey: Promise<LibrarySurvey> | undefined;
  /** When the last whole reading began, and when it is to be read again. */
  #surveyedAt = 0;
  #expiresAt = 0;
  /** Settles once every whole reading so far has; never rejects. */
  #surveying: Promise<unknown> = Promise.resolve();
  /** Whether the reading kept has yet to begin, and so will notice any change. */
  #isQueued = false;
  /** Counts the readings of changed files, which change the library in place. */
  #updates = 0;
  /** The lists as last sorted, and everything that decided them. */
  #sorted: { decidedBy: readonly unknown[]; lists: SortedFiles } | undefined;
  /** Files that changed since they were read. */
  readonly #changedIds = new Set<string>();

  // Listens from the start, so no change slips between two reads.
  constructor(options: BreakScanOverviewOptions) {
    this.#options = options;
    options.breakScans.watch(this);
  }

  /** Has one file read again before the next answer. */
  itemChanged(mediaItemId: string): void {
    this.#changedIds.add(mediaItemId);
  }

  /** Has the whole library read again before the next answer. */
  allChanged(): void {
    if (!this.#isQueued) this.#survey = undefined;
  }

  /** Sums up the work: what it is doing, how far it is, and how long is left. */
  async status(): Promise<BreakScanStatus> {
    const { breakScans, now } = this.#options;
    const { survey, filesLeft } = await this.#upToDate();
    // Nothing is waited for from here on, so all of it is of one moment.
    const progress = breakScans.progress();
    const { running, isPaused, isScanning, maxRunning } = progress;
    const lists = this.#sort(survey, filesLeft, progress);
    const left = [...lists.checking, ...lists.up_next];
    const tomorrow = now() + DAY_MS;
    // They are ready once the last of them is, and whatever goes before it.
    const lastOfDay = left.findLastIndex(({ mediaItemId }) => {
      const airing = survey.airings.get(mediaItemId);
      return (
        airing !== undefined &&
        // Another channel shows no breaks, and nothing is checked early for it.
        survey.decidingChannels.has(airing.channel.id) &&
        airing.startsAt < tomorrow
      );
    });
    const estimate = (files: readonly FileReport[]) =>
      estimateTimeLeft(files, lists.finished, maxRunning);
    return {
      state: stateOf({
        isPaused,
        // A scan lets what is under way go on, and keeps more from starting.
        isWaitingForScan:
          isScanning && running.size === 0 && !progress.isMeasuringLoudness,
        isChecking: running.size > 0,
        hasFilesLeft: left.length > 0,
        hasLoudnessLeft: progress.hasLoudnessLeft,
        hasBegun:
          survey.decidingChannels.size > 0 ||
          lists.checked.length > 0 ||
          lists.failed.length > 0 ||
          lists.waiting.forRetry + lists.waiting.forFile > 0,
      }),
      hasStartedUnasked: progress.hasStartedUnasked,
      cannotUseFfmpeg: progress.cannotUseFfmpeg,
      uncheckedShows: {
        count: lists.uncheckedShowCount,
        channelNumber: onlyOne([...survey.decidingChannels.values()]),
      },
      counts: {
        checking: lists.checking.length,
        up_next: lists.up_next.length,
        checked: lists.checked.length,
        failed: lists.failed.length,
      },
      waiting: lists.waiting,
      totalCount: left.length + lists.checked.length,
      // One whose latest check failed has only the time of that.
      lastFinishedAt:
        lists.checked.find(({ failureReason }) => failureReason === null)
          ?.finishedAt ?? null,
      nextDayMsLeft: estimate(left.slice(0, lastOfDay + 1)),
      allMsLeft: estimate(left),
    };
  }

  /** Lists one page of a list; `total` counts what the search and filter keep. */
  async list({
    list,
    filter,
    search,
    limit,
    offset,
  }: FileListQuery): Promise<{ files: ListedFile[]; total: number }> {
    const { breakScans, mediaItems, now } = this.#options;
    const matching =
      search === "" ? undefined : await mediaItems.findIdsMatching(search);
    const { survey, filesLeft } = await this.#upToDate();
    const progress = breakScans.progress();
    const { running } = progress;
    const readAt = now();
    const lists = this.#sort(survey, filesLeft, progress);
    const files = (
      list === "checked" && filter !== undefined
        ? filterChecked(lists, filter)
        : lists[list]
    ).filter(({ mediaItemId }) => matching?.has(mediaItemId) ?? true);
    const page = files.slice(offset, offset + limit);
    const items = await mediaItems.listByIds(
      page.map(({ mediaItemId }) => mediaItemId),
    );
    return {
      files: page.flatMap((file) => {
        const item = items.get(file.mediaItemId);
        // Removed from the catalog a moment ago.
        if (item === undefined) return [];
        const startedAt = running.get(file.mediaItemId);
        return [
          {
            ...file,
            item,
            runningMs: startedAt === undefined ? null : readAt - startedAt,
            nextAiring: survey.airings.get(file.mediaItemId) ?? null,
          },
        ];
      }),
      total: files.length,
    };
  }

  /**
   * Gives the library as it is now, reading no more of it than changed, and what
   * kraziTV chose itself, in the order the checks take it in. A file leaves that
   * as its check starts, so look at it only once nothing is waited for.
   */
  async #upToDate(): Promise<{
    survey: LibrarySurvey;
    filesLeft: readonly FileLeft[];
  }> {
    for (;;) {
      const left = await this.#options.breakScans.filesLeft();
      const survey = await this.#refresh(left.workedOutAt);
      // A check that ended meanwhile would show as waiting again.
      if (this.#changedIds.size > 0) continue;
      return { survey, filesLeft: left.files };
    }
  }

  /**
   * Sorts the files into their lists, or gives them as last sorted while nothing
   * that decides it has changed. Many windows ask in the same moment, and
   * sorting a large library for each would hold the server up.
   */
  #sort(
    survey: LibrarySurvey,
    filesLeft: readonly FileLeft[],
    progress: BreakScanProgress,
  ): SortedFiles {
    const { running, missingIds, unreadableRootIds } = progress;
    const decidedBy = [
      survey,
      this.#updates,
      filesLeft,
      filesLeft.length,
      [...running.keys()].join(),
      missingIds.size,
      unreadableRootIds.join(),
    ];
    const last = this.#sorted;
    if (last?.decidedBy.every((value, index) => value === decidedBy[index])) {
      return last.lists;
    }
    const leftIds = filesLeft.map(({ mediaItemId }) => mediaItemId);
    const lists = sortIntoLists(survey, leftIds, progress);
    this.#sorted = { decidedBy, lists };
    return lists;
  }

  /**
   * Starts whatever read the library as kept needs, or joins the one under way.
   * Each read of changed files follows the one before it, so an older answer
   * never replaces a newer one. An order worked out since the library was read
   * has it read again: a retry came due, or a program started.
   */
  #refresh(orderedAt: number): Promise<LibrarySurvey> {
    const { db, now } = this.#options;
    const kept = this.#survey;
    if (kept !== undefined && this.#isQueued) return kept;
    let survey: Promise<LibrarySurvey>;
    if (
      kept === undefined ||
      now() >= this.#expiresAt ||
      orderedAt > this.#surveyedAt
    ) {
      survey = this.#readWhole();
    } else if (this.#changedIds.size > 0) {
      const changedIds = [...this.#changedIds];
      this.#changedIds.clear();
      survey = kept.then(async (read) => {
        await updateSurvey(db, read, changedIds, this.#runningIds(), now());
        this.#updates += 1;
        return read;
      });
    } else {
      return kept;
    }
    this.#survey = survey;
    // Whoever asked hears of the failure; the next one to ask starts over.
    survey.catch(() => {
      if (this.#survey === survey) this.#survey = undefined;
    });
    return survey;
  }

  /**
   * The files being checked at this moment. Look only once the changes to read
   * are taken: a check that ends later then has its file read again.
   */
  #runningIds(): string[] {
    return [...this.#options.breakScans.progress().running.keys()];
  }

  /**
   * Reads the whole library once any earlier reading has ended, since several
   * beside each other would hold the server up together.
   */
  #readWhole(): Promise<LibrarySurvey> {
    const { db, breakScans, now } = this.#options;
    this.#isQueued = true;
    const survey = this.#surveying.then(async () => {
      const readAt = now();
      this.#isQueued = false;
      this.#surveyedAt = readAt;
      this.#expiresAt = readAt + SURVEY_LIFETIME_MS;
      this.#changedIds.clear();
      const channelIds = await breakScans.channelsWithCommercials();
      const read = await surveyLibrary(
        db,
        channelIds,
        this.#runningIds(),
        readAt,
      );
      this.#expiresAt = Math.min(this.#expiresAt, read.changesAt);
      return read;
    });
    this.#surveying = survey.catch(() => {});
    return survey;
  }
}

/** Gives the one value there is, or null when there are more or none. */
function onlyOne(values: readonly string[]): string | null {
  const [first] = values;
  return first !== undefined && values.length === 1 ? first : null;
}

/** Decides what the work is doing, in the order that `OverviewState` explains. */
function stateOf({
  isPaused,
  isWaitingForScan,
  isChecking,
  hasFilesLeft,
  hasLoudnessLeft,
  hasBegun,
}: {
  isPaused: boolean;
  isWaitingForScan: boolean;
  isChecking: boolean;
  hasFilesLeft: boolean;
  hasLoudnessLeft: boolean;
  hasBegun: boolean;
}): OverviewState {
  if (isPaused) return "paused";
  if (hasFilesLeft || hasLoudnessLeft) {
    if (isWaitingForScan) return "waiting_for_media_scan";
    return hasLoudnessLeft && !isChecking ? "measuring_loudness" : "running";
  }
  return hasBegun ? "caught_up" : "nothing_to_check";
}

/** Narrows the checked files as `CheckedFilter` says. */
function filterChecked(
  { checked, unlisted }: ReturnType<typeof sortIntoLists>,
  filter: CheckedFilter,
): FileReport[] {
  switch (filter) {
    case "uses_chapter_marks":
      return unlisted.filter((file) => file.usesChapterMarks);
    case "edited":
      return [...checked, ...unlisted]
        .filter((file) => file.isEdited)
        .sort(newestFirst);
    default:
      return checked.filter((file) => matchesBreaks(file, filter));
  }
}
