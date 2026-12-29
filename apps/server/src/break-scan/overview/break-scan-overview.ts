import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { MediaItemRepository } from "../../media-items/persistence/media-item-repository.js";
import type { BreakScanService } from "../break-scan-service.js";
import type { BreakScanWatcher } from "../contracts.js";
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
import { newestFirst, sortIntoLists } from "./sort-into-lists.js";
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
    "watch" | "progress" | "channelsWithCommercials"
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
  #surveyedAt = 0;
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
    this.#survey = undefined;
  }

  /** Sums up the work: what it is doing, how far it is, and how long is left. */
  async status(): Promise<BreakScanStatus> {
    const { breakScans, now } = this.#options;
    const survey = await this.#upToDate();
    // Nothing is waited for from here on, so all of it is of one moment.
    const { running, isPaused, isScanning, maxRunning } = breakScans.progress();
    const lists = sortIntoLists(survey, running.keys());
    const left = [...lists.checking, ...lists.up_next];
    const finished = lists.checked.flatMap((file) =>
      file.tookMs === null ? [] : [{ ...file, tookMs: file.tookMs }],
    );
    const tomorrow = now() + DAY_MS;
    // They are ready once the last of them is, and whatever goes before it.
    const lastOfDay = left.findLastIndex(({ mediaItemId }) => {
      const airing = survey.airings.get(mediaItemId);
      return airing !== undefined && airing.startsAt < tomorrow;
    });
    const estimate = (files: readonly FileReport[]) =>
      estimateTimeLeft(files, finished, maxRunning);
    return {
      state: stateOf({
        isPaused,
        isWaitingForScan: isScanning && running.size === 0,
        hasFilesLeft: left.length > 0,
        hasBegun:
          survey.hasChannels ||
          lists.checked.length > 0 ||
          lists.failed.length > 0,
      }),
      counts: {
        checking: lists.checking.length,
        up_next: lists.up_next.length,
        checked: lists.checked.length,
        failed: lists.failed.length,
      },
      totalCount: left.length + lists.checked.length,
      lastFinishedAt: lists.checked[0]?.finishedAt ?? null,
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
    const survey = await this.#upToDate();
    const { running } = breakScans.progress();
    const readAt = now();
    const lists = sortIntoLists(survey, running.keys());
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

  /** Gives the library as it is now, reading no more of it than changed. */
  async #upToDate(): Promise<LibrarySurvey> {
    let survey = await this.#refresh();
    // A check that ended meanwhile would show as waiting again.
    while (this.#changedIds.size > 0) survey = await this.#refresh();
    return survey;
  }

  /**
   * Starts whatever read the library as kept needs, or joins the one under way.
   * Each read of changed files follows the one before it, so an older answer
   * never replaces a newer one.
   */
  #refresh(): Promise<LibrarySurvey> {
    const { db, breakScans, now } = this.#options;
    const kept = this.#survey;
    const readAt = now();
    let survey: Promise<LibrarySurvey>;
    if (kept === undefined || readAt - this.#surveyedAt >= SURVEY_LIFETIME_MS) {
      this.#surveyedAt = readAt;
      this.#changedIds.clear();
      survey = breakScans
        .channelsWithCommercials()
        .then((channelIds) => surveyLibrary(db, channelIds, readAt));
    } else if (this.#changedIds.size > 0) {
      const changedIds = [...this.#changedIds];
      this.#changedIds.clear();
      survey = kept.then(async (read) => {
        await updateSurvey(db, read, changedIds, readAt);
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
}

/** Decides what the work is doing, in the order that `OverviewState` explains. */
function stateOf({
  isPaused,
  isWaitingForScan,
  hasFilesLeft,
  hasBegun,
}: {
  isPaused: boolean;
  isWaitingForScan: boolean;
  hasFilesLeft: boolean;
  hasBegun: boolean;
}): OverviewState {
  if (isPaused) return "paused";
  if (hasFilesLeft)
    return isWaitingForScan ? "waiting_for_media_scan" : "running";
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
