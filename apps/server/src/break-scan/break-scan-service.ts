import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { FastifyBaseLogger } from "fastify";

import type { CatalogRemovalTarget } from "../catalog-removal/contracts.js";
import {
  checkFile,
  readUnreadChapters,
  type FileCheckTools,
} from "./check-file.js";
import type {
  BreakCheckOutcome,
  BreakCheckRequest,
  BreakCheckTarget,
  BreakEdit,
  BreakEditResult,
  ItemBreaks,
} from "./contracts.js";
import type { BreakScanRepository } from "./persistence/break-scan-repository.js";

/**
 * How long the files left stay in the order worked out for them. Long enough
 * not to read a large library's programming before every file, short enough to
 * follow a schedule that grows without a change to programming.
 */
const ORDER_LIFETIME_MS = 60 * 60_000;

interface BreakScanOptions extends FileCheckTools {
  breaks: BreakScanRepository;
  /** The channels whose shows are checked without the owner asking. */
  channelsWithCommercials: () => Promise<readonly string[]>;
  /** How many files may be checked at once. */
  maxRunning: number;
  /** Whether a catalog scan of any root is running, which no check starts beside. */
  isScanning: () => boolean;
  now: () => number;
  log: Pick<FastifyBaseLogger, "warn" | "error">;
}

/** One check under way, from before its file is opened until it is saved. */
interface RunningCheck {
  target: BreakCheckTarget;
  stop: AbortController;
  /**
   * Whether shutdown or a removal ended it, so it says nothing about the file.
   * The stop alone cannot tell, since a decode may abort it by itself.
   */
  isCalledOff: boolean;
  /** Whether a request for the item was accepted since it started. */
  isAskedAgain: boolean;
  /** Settles once it has ended and its place is free; never rejects. */
  done: Promise<void>;
}

/** The files to check unasked, as last worked out; each leaves as its turn comes. */
interface FilesLeft {
  mediaItemIds: string[];
  workedOutAt: number;
  /** The look it was worked out for; a later one makes it out of date. */
  look: number;
}

/**
 * Checks files for breaks, a few at once and never starting one while a catalog
 * scan runs: first those the owner asked for, then what is left of the shows of
 * channels with commercials, soonest to air first. Only requests are stored.
 * What is left is worked out from the catalog, so a shutdown loses only the
 * checks under way.
 */
export class BreakScanService {
  readonly #options: BreakScanOptions;
  /** The checks under way, by media item. */
  readonly #running = new Map<string, RunningCheck>();
  #left: FilesLeft | undefined;
  /** Counts the times `lookAgain` was called. */
  #look = 0;
  /**
   * Counts the calls of `#fillPlaces`, so a choice under way notices them.
   * Whatever gives a request its turn has to call it, or the request would not
   * start in an idle service either.
   */
  #fillings = 0;
  #closing = false;
  /** Settles once every filling of free places so far has; never rejects. */
  #filled: Promise<void> = Promise.resolve();

  // Every collaborator is injected so tests drive scans and the detector.
  constructor(options: BreakScanOptions) {
    this.#options = options;
  }

  /** Asks for one item to be checked, without waiting for the check. */
  request(mediaItemId: string): Promise<BreakCheckRequest> {
    const { breaks, now } = this.#options;
    return breaks.request(mediaItemId, now(), () => {
      const check = this.#running.get(mediaItemId);
      if (check !== undefined) check.isAskedAgain = true;
      // Here and not after the commit, or a choice could end between the two.
      // Nothing waits for the filling here, and its reads wait for the commit.
      this.#fillPlaces();
    });
  }

  /** Stores one owner's edit, even while a check of the item is under way. */
  edit(mediaItemId: string, edit: BreakEdit): Promise<BreakEditResult> {
    return this.#options.breaks.edit(mediaItemId, edit);
  }

  /** Describes one item's breaks, or returns undefined when it is not cataloged. */
  async read(mediaItemId: string): Promise<ItemBreaks | undefined> {
    const stored = await this.#options.breaks.read(mediaItemId);
    if (stored === undefined) return undefined;
    const { isRequested, ...breaks } = stored;
    const isChecking = this.#running.has(mediaItemId);
    return {
      ...breaks,
      request: isChecking ? "checking" : isRequested ? "waiting" : null,
    };
  }

  /**
   * Works out what is left again and checks it. Call it whenever that may have
   * changed or a check may have become possible: at boot, when a catalog scan
   * ends, and when a channel's shows change or it is deleted. Nothing from the
   * old list starts after this returns.
   */
  lookAgain(): void {
    this.#look += 1;
    this.#fillPlaces();
  }

  /**
   * Stops the checks under way of items just removed from the catalog, so the
   * next files need not wait for them. Call it once the removal has committed,
   * which already took the items' requests.
   */
  stopRemoved(removed: CatalogRemovalTarget): void {
    for (const check of this.#running.values()) {
      const { mediaItemId, mediaRootId } = check.target;
      const isRemoved =
        "mediaRootId" in removed
          ? removed.mediaRootId === mediaRootId
          : removed.mediaItemIds.includes(mediaItemId);
      if (isRemoved) callOff(check);
    }
  }

  /**
   * Stops the checks under way and waits for them, so the database can close
   * afterwards. A result being saved is saved whole.
   */
  async shutdown(): Promise<void> {
    this.#closing = true;
    this.#running.forEach(callOff);
    // First, since a filling under way still reads the database.
    await this.#filled;
    await Promise.all([...this.#running.values()].map(({ done }) => done));
  }

  /**
   * Starts checks until every place is taken, once any earlier filling has
   * ended, so two never choose the same file. An earlier one still choosing
   * looks for requests again first.
   */
  #fillPlaces(): void {
    this.#fillings += 1;
    this.#filled = this.#filled
      .then(async () => {
        while (this.#mayStart()) {
          const target = await this.#findNext();
          // Asked again after the wait: a scan or shutdown may have begun.
          if (target === undefined || !this.#mayStart()) return;
          this.#start(target);
        }
      })
      .catch((err: unknown) => {
        // Only storage can fail here. The files stay for the next look.
        this.#options.log.error({ err }, "Looking for breaks failed");
      });
  }

  /** Whether a check may start now. */
  #mayStart(): boolean {
    return (
      !this.#closing &&
      this.#running.size < this.#options.maxRunning &&
      !this.#options.isScanning()
    );
  }

  /**
   * Finds the file to check next: a requested one, or the first one left. Gives
   * up when no check may start any more, since looking can take a while.
   */
  async #findNext(): Promise<BreakCheckTarget | undefined> {
    const { breaks } = this.#options;
    let searchedAt: number | undefined;
    while (this.#mayStart()) {
      // Read first, so a change during any wait below is noticed.
      const fillings = this.#fillings;
      // Searching reads the whole catalog, so not before every file passed over.
      if (searchedAt !== fillings) {
        const requested = await breaks.findNextRequested([
          ...this.#running.keys(),
        ]);
        if (requested !== undefined) return requested;
        searchedAt = fillings;
      }

      const left = await this.#findLeft();
      // One being checked stays listed, in case its file changes meanwhile.
      const index = left.mediaItemIds.findIndex((id) => !this.#running.has(id));
      const id = index < 0 ? undefined : left.mediaItemIds[index];
      const target = id === undefined ? undefined : await breaks.findLeft(id);
      // Chosen only if nothing asked for places to be filled meanwhile: a
      // request may go first now, or the list be out of date. The file then
      // keeps its place in the list.
      if (fillings === this.#fillings) {
        if (id === undefined) return undefined;
        left.mediaItemIds.splice(index, 1);
        if (target !== undefined) return target;
      }
      // Thousands of files in a row may need no check any more, and passing
      // over them must not hold up the server.
      await yieldToEventLoop();
    }
    return undefined;
  }

  /** Gives the files left, worked out again once they may be out of date. */
  async #findLeft(): Promise<FilesLeft> {
    const { breaks, channelsWithCommercials, now } = this.#options;
    const current = this.#left;
    if (
      current?.look === this.#look &&
      now() - current.workedOutAt < ORDER_LIFETIME_MS
    ) {
      return current;
    }
    // Read first, so a look asked for meanwhile puts this list out of date.
    const look = this.#look;
    const workedOutAt = now();
    const channelIds = await channelsWithCommercials();
    const mediaItemIds = await breaks.findFilesLeft(channelIds, workedOutAt);
    this.#left = { mediaItemIds, workedOutAt, look };
    return this.#left;
  }

  /** Takes a place for one file's check and leaves it running. */
  #start(target: BreakCheckTarget): void {
    const check: RunningCheck = {
      target,
      stop: new AbortController(),
      isCalledOff: false,
      isAskedAgain: false,
      done: Promise.resolve(),
    };
    this.#running.set(target.mediaItemId, check);
    check.done = this.#run(check);
  }

  /** Runs one check to its end, then gives its place to the next file. */
  async #run(check: RunningCheck): Promise<void> {
    const { mediaItemId } = check.target;
    try {
      await this.#check(check);
      this.#running.delete(mediaItemId);
      this.#fillPlaces();
    } catch (err) {
      // Only storage can fail here. The place stays empty until the next look,
      // or a file that cannot be saved would be checked over and over.
      this.#running.delete(mediaItemId);
      this.#options.log.error({ err, mediaItemId }, "Saving breaks failed");
    }
  }

  /** Checks one file and saves how it went, unless there is nothing to save. */
  async #check(check: RunningCheck): Promise<void> {
    const { breaks, now, log } = this.#options;
    const { target } = check;
    const outcome = await this.#lookThrough(check);
    if (outcome === undefined || check.isCalledOff) return;
    if (outcome.kind === "failed") {
      log.warn(
        { err: outcome.error, mediaItemId: target.mediaItemId },
        "Looking for breaks in a file failed",
      );
    }
    await breaks.finish(target, outcome, now(), () => check.isAskedAgain);
  }

  /**
   * Reads the file's chapters if no scan has, then looks through it. Returns
   * undefined when the check was called off, or when kraziTV chose the file and
   * its marks are breaks enough. A request made meanwhile then has its own turn.
   */
  async #lookThrough(
    check: RunningCheck,
  ): Promise<BreakCheckOutcome | undefined> {
    const { target, stop } = check;
    if (target.hasUnreadChapters) {
      const read = await readUnreadChapters(
        target.path,
        stop.signal,
        this.#options,
      );
      if (check.isCalledOff) return undefined;
      if (read.kind === "failed") return read;
      const usesChapterMarks = await this.#options.breaks.saveChapters(
        target.mediaItemId,
        read.chapters,
      );
      // Asked again after the wait, or a stopped check would open the file.
      if (check.isCalledOff) return undefined;
      if (usesChapterMarks && !target.isRequested) return undefined;
    }
    return checkFile(target, stop, this.#options);
  }
}

/** Ends one check without a result. */
function callOff(check: RunningCheck): void {
  check.isCalledOff = true;
  check.stop.abort();
}
