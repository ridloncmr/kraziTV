import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { ScheduledTask, TimerScheduler } from "@krazitv/signal";
import type { FastifyBaseLogger } from "fastify";

import type { CatalogRemovalTarget } from "../catalog-removal/contracts.js";
import { LONGEST_TIMER_MS } from "../runtime/longest-timer.js";
import type {
  AskedFiles,
  AskedFilesCount,
  AskedFilesRefusal,
  BreakCheckOutcome,
  BreakCheckRequest,
  BreakCheckTarget,
  BreakEdit,
  BreakEditResult,
  BreakScanProgress,
  BreakScanWatcher,
  CheckNextRequest,
  ItemBreaks,
  ScannedFiles,
  UnmeasuredFile,
} from "./contracts.js";
import { checkFile, type FileDecoders } from "./file-check/check-file.js";
import { CountedTries } from "./file-check/counted-tries.js";
import { isOutOfReach } from "./file-check/is-out-of-reach.js";
import { isStartFailure } from "./file-check/is-start-failure.js";
import {
  MediaRootReads,
  type MediaRootReadsOptions,
} from "./file-check/media-root-reads.js";
import { RestingFiles } from "./file-check/resting-files.js";
import { UnmeasuredFiles } from "./loudness/unmeasured-files.js";
import { FilesLeftOrder, type FilesLeft } from "./order/files-left-order.js";
import type { BreakScanRepository } from "./persistence/break-scan-repository.js";

/**
 * How long after storage failed, or FFmpeg could not be started, the service
 * looks again. Not less than a media root rests, since each look tries the roots
 * that cannot be read again.
 */
const STORAGE_REST_MS = 10 * 60_000;

/**
 * How many files may be checked at once while a channel is on the air. It is
 * for a hard drive the channel reads from too, where idle disk priority is
 * ignored: low processor priority alone let three at once pause a channel for
 * 0.8 s on the reference machine, and six for 1.9 s.
 */
const MAX_RUNNING_ON_AIR = 2;

interface BreakScanOptions
  extends
    FileDecoders,
    Pick<MediaRootReadsOptions, "readState" | "assertListed"> {
  breaks: BreakScanRepository;
  /** The channels whose shows are checked without the owner asking. */
  channelsWithCommercials: () => Promise<readonly string[]>;
  /** How many files may be checked at once while no channel is on the air. */
  maxRunning: number;
  /** Whether any channel stream worker is active, which slows the checks. */
  isOnAir: () => boolean;
  /** Whether a catalog scan of any root is running, which no check starts beside. */
  isScanning: () => boolean;
  now: () => number;
  timers: TimerScheduler;
  log: Pick<FastifyBaseLogger, "warn" | "error">;
}

/**
 * How long FFmpeg has to run on a file to be known to have started. One that
 * cannot start ends within moments, and nothing else tells before its end.
 */
const STARTED_AFTER_MS = 3_000;

/** One filling of the free places. */
interface Filling {
  /**
   * Set once a check it started could not be made or stored; it then starts no
   * more.
   */
  isStopped: boolean;
}

/** One check under way, from before its file is opened until it is saved. */
interface RunningCheck {
  target: BreakCheckTarget;
  startedAt: number;
  /** What started it, and stops if it cannot be made or stored. */
  filling: Filling;
  /** When FFmpeg was asked to decode the file; undefined before, or if it could not. */
  decodingSince?: number | undefined;
  /**
   * Aborted when shutdown, a pause, a channel starting, a removal or a new clip
   * type ends it, so it says nothing about the file.
   */
  calledOff: AbortController;
  /**
   * Whether the owner asked for the item, or for another look at every file,
   * since it started: what it read of the file may be out of date.
   */
  isAskedAgain: boolean;
  /** Whether a pause leaves it running, which the owner may ask for meanwhile. */
  runsWhilePaused: boolean;
  /** Settles once it has ended and its place is free; never rejects. */
  done: Promise<void>;
}

/**
 * Checks files for breaks, a few at once, fewer while a channel is on the air,
 * and never starting one while a catalog scan runs: first those the owner asked
 * for, then what is left of the shows of channels with commercials, soonest to
 * air first. Clips and whatever else a bucket holds take the same places, ahead
 * of all but a file the owner wants at once, to have their loudness measured;
 * no list or count tells of them, only whether any are left. A failed file gets
 * one retry an hour later. One that is not on the disk, or whose media root
 * cannot be read, waits until it is back. Once a check cannot be stored, or
 * FFmpeg cannot be started, no more start until another check ends well or a
 * while has passed. While paused, only the files the owner wants checked even
 * then are. Only requests, tries and the pause are stored. What is left is worked
 * out from the catalog, so a shutdown, a pause or a channel starting loses only
 * the work of the checks it stops.
 */
export class BreakScanService {
  readonly #options: BreakScanOptions;
  readonly #roots: MediaRootReads;
  /** The checks under way, by media item. */
  readonly #running = new Map<string, RunningCheck>();
  /** Files passed over until their rest ends, a look or a request for them. */
  readonly #resting: RestingFiles;
  /** The tries of checks for breaks, and apart from them those of measuring. */
  readonly #checkTries: CountedTries;
  readonly #measureTries: CountedTries;
  /** What to check unasked, in order; whatever may change it says so here. */
  readonly #left: FilesLeftOrder;
  /** What to measure the loudness of. */
  readonly #unmeasured: UnmeasuredFiles;
  /**
   * Counts the calls of `#fillPlaces`, so a choice under way notices them.
   * Whatever gives a request its turn has to call it, or the request would not
   * start in an idle service either.
   */
  #fillings = 0;
  /** The filling under way, or the last one. */
  #filling: Filling = { isStopped: false };
  /** Looks again a while after storage failed. */
  #storageRest: ScheduledTask | undefined;
  /** Looks again when the next failed file is due its retry; set while idle. */
  #retry: ScheduledTask | undefined;
  /** Once loaded, changes only with a call of `#fillPlaces`, which notices it. */
  #isPaused = false;
  /** Whether FFmpeg could not be started by the last check that tried to its end. */
  #cannotUseFfmpeg = false;
  /** Whether FFmpeg started on a file the owner did not ask for; never unset. */
  #hasStartedUnasked = false;
  #closing = false;
  #watcher: BreakScanWatcher | undefined;
  /** Settles once every filling of free places so far has; never rejects. */
  #filled: Promise<void> = Promise.resolve();

  // Every collaborator is injected so tests drive scans and the detector.
  constructor(options: BreakScanOptions) {
    this.#options = options;
    this.#roots = new MediaRootReads({
      ...options,
      onRested: () => this.#wake(),
    });
    this.#resting = new RestingFiles(options.timers, () => this.lookAgain());
    this.#left = new FilesLeftOrder({
      ...options,
      unreadableRootIds: () => this.#roots.restingIds(),
    });
    const { breaks, now } = options;
    this.#unmeasured = new UnmeasuredFiles(breaks);
    this.#checkTries = new CountedTries({
      start: (target) => breaks.startTry(target, now()),
      giveBack: (id) => breaks.giveBackTry(id),
    });
    this.#measureTries = new CountedTries({
      start: (target) => this.#startMeasuring(target),
      giveBack: (id) => breaks.giveBackMeasuring(id),
    });
  }

  /** Reads the stored pause; run before the first look or request. */
  async load(): Promise<void> {
    this.#isPaused = await this.#options.breaks.readPaused();
  }

  /** Tells one watcher of every change to what there is to check from now on. */
  watch(watcher: BreakScanWatcher): void {
    this.#watcher = watcher;
  }

  /** Describes what is going on now, which nothing stores but the pause. */
  progress(): BreakScanProgress {
    return {
      isPaused: this.#isPaused,
      hasStartedUnasked:
        this.#hasStartedUnasked ||
        [...this.#running.values()].some(
          (check) => isUnasked(check.target) && this.#isDecoding(check),
        ),
      cannotUseFfmpeg: this.#isFfmpegUnavailable(),
      isScanning: this.#options.isScanning(),
      maxRunning: this.#placeCount(),
      running: new Map(
        [...this.#running]
          .filter(([, { target }]) => !target.isLoudnessOnly)
          .map(([id, { startedAt }]) => [id, startedAt]),
      ),
      hasLoudnessLeft: this.#hasLoudnessLeft(),
      isMeasuringLoudness: this.#isMeasuringLoudness(),
      missingIds: this.#resting.missingIds(),
      unreadableRootIds: this.#roots.restingIds(),
    };
  }

  /** The files checked unasked, in the very order the next one is taken from. */
  filesLeft(): Promise<FilesLeft> {
    return this.#left.read();
  }

  /** The channels whose shows are checked without the owner asking. */
  channelsWithCommercials(): Promise<readonly string[]> {
    return this.#options.channelsWithCommercials();
  }

  /**
   * Asks for one item to be checked ahead of all others and even while paused,
   * without waiting for the check.
   */
  request(mediaItemId: string): Promise<BreakCheckRequest> {
    const { breaks, now } = this.#options;
    return breaks.request(mediaItemId, now(), () => {
      const check = this.#running.get(mediaItemId);
      // One that only measures it is no answer to the request, which then waits.
      if (check !== undefined && !check.target.isLoudnessOnly) {
        check.runsWhilePaused = true;
      }
      this.#heedRequests([mediaItemId]);
    });
  }

  /**
   * Asks for many items to be checked in their turn, and answers how many. Those
   * whose own marks are enough are left out unless included or picked themselves.
   */
  requestMany(
    files: AskedFiles,
    includesChapterMarks: boolean,
  ): Promise<number | AskedFilesRefusal> {
    const { breaks, now } = this.#options;
    return breaks.requestMany(files, includesChapterMarks, now(), (ids) =>
      this.#heedRequests(ids),
    );
  }

  /** Counts what `requestMany` would ask for, writing nothing. */
  countAsked(files: AskedFiles): Promise<AskedFilesCount | AskedFilesRefusal> {
    return this.#options.breaks.countAsked(files);
  }

  /**
   * Counts the files a media scan just read that will be checked with nothing
   * more from the owner, for the scan's results. None are while paused.
   */
  async countScanned(scanned: ScannedFiles): Promise<number> {
    const { breaks, channelsWithCommercials, now } = this.#options;
    if (this.#isPaused) return 0;
    return breaks.countScanned(await channelsWithCommercials(), scanned, now());
  }

  /** Moves one waiting item to the front, which starts nothing while paused. */
  async checkNext(mediaItemId: string): Promise<CheckNextRequest> {
    const { breaks, channelsWithCommercials, now } = this.#options;
    const channelIds = await channelsWithCommercials();
    return breaks.checkNext(mediaItemId, channelIds, now(), () =>
      this.#heedRequests([mediaItemId]),
    );
  }

  /**
   * Gives requests their turn, inside the transaction that stores them and not
   * after its commit, or a choice could end between the two. Nothing waits for
   * the filling here, and its reads wait for the commit.
   */
  #heedRequests(mediaItemIds: readonly string[]): void {
    for (const id of mediaItemIds) {
      const check = this.#running.get(id);
      if (check !== undefined) check.isAskedAgain = true;
      this.#resting.release(id);
    }
    // The owner may have just plugged the drive back in. Its other files have
    // to be listed again too, since the timer that would do so is gone.
    if (this.#roots.release()) this.#left.putOutOfDate();
    this.#watcher?.allChanged();
    this.#fillPlaces();
  }

  /**
   * Stops the checks under way, giving their tries back, and starts none but
   * those the owner wants even while paused, which go on. Lasts until `resume`,
   * through a restart. A result being saved is saved whole.
   */
  async pause(): Promise<void> {
    await this.#options.breaks.savePaused(true);
    this.#isPaused = true;
    for (const check of this.#running.values()) {
      if (!check.runsWhilePaused) check.calledOff.abort();
    }
    // Those left the order as they started, and wait in it again.
    this.#left.putOutOfDate();
    this.#fillPlaces();
  }

  /** Ends a pause: what it stopped starts over, and the rest goes on. */
  async resume(): Promise<void> {
    await this.#options.breaks.savePaused(false);
    this.#isPaused = false;
    // The files it stopped left the list as they started, so it is made anew.
    this.#wake();
  }

  /**
   * Stops the checks under way beyond those that may run beside a channel, giving
   * their tries back. Call it as a channel starts, once `isOnAir` says so: left
   * to end, they would share its drive for minutes. Those that have run longest
   * go on, so the least work is lost. The others keep their requests and their
   * place in the order, ahead of every file that has not started.
   */
  giveWay(): void {
    // In the order they started. One called off already is ending by itself.
    const goingOn = [...this.#running.values()].filter(
      ({ calledOff }) => !calledOff.signal.aborted,
    );
    for (const { calledOff } of goingOn.slice(this.#placeCount())) {
      calledOff.abort();
    }
  }

  /** Stores one owner's edit, even while a check of the item is under way. */
  async edit(mediaItemId: string, edit: BreakEdit): Promise<BreakEditResult> {
    const result = await this.#options.breaks.edit(mediaItemId, edit);
    this.#watcher?.itemChanged(mediaItemId);
    return result;
  }

  /** Describes one item's breaks, or returns undefined when it is not cataloged. */
  async read(mediaItemId: string): Promise<ItemBreaks | undefined> {
    const { breaks: scans, now } = this.#options;
    const stored = await scans.read(mediaItemId, now());
    if (stored === undefined) return undefined;
    const { mediaRootId, isAvailable, isRequested, ...breaks } = stored;
    const running = this.#running.get(mediaItemId);
    const isChecking = running?.target.isLoudnessOnly === false;
    const isScanning = this.#options.isScanning();
    return {
      ...breaks,
      // During a media scan that is what holds it up, whatever else would.
      cannotUseFfmpeg: !isScanning && this.#isFfmpegUnavailable(),
      isOutOfReach:
        !isScanning &&
        (!isAvailable ||
          isOutOfReach(
            { mediaItemId, mediaRootId },
            {
              missingIds: this.#resting.missingIds(),
              unreadableRootIds: this.#roots.restingIds(),
            },
          )),
      request: isChecking ? "checking" : isRequested ? "waiting" : null,
    };
  }

  /**
   * Works out what is left again and checks it. Call it whenever that may have
   * changed or a check may have become possible: at boot, when a catalog scan
   * ends, when a media root is turned on or off, when files get another clip
   * type, and when a channel's shows or commercials change or it is deleted.
   * Nothing from the old list starts after this returns, and media roots that
   * could not be read and files that rest are tried again. A check of a file
   * that is no show any more is stopped soon after.
   */
  lookAgain(): void {
    this.#resting.releaseAll();
    for (const check of this.#running.values()) check.isAskedAgain = true;
    this.#wake();
  }

  /**
   * Looks again when a timer says so. Resting files stay as they are, or a
   * shorter rest than theirs would have them all tried again.
   */
  #wake(): void {
    this.#roots.release();
    this.#left.putOutOfDate();
    this.#unmeasured.putOutOfDate();
    this.#watcher?.allChanged();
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
      if (isRemoved) check.calledOff.abort();
    }
    this.#watcher?.allChanged();
  }

  /**
   * Stops the checks under way and waits for them, so the database can close
   * afterwards. A result being saved is saved whole.
   */
  async shutdown(): Promise<void> {
    this.#closing = true;
    for (const check of this.#running.values()) check.calledOff.abort();
    this.#roots.close();
    this.#resting.releaseAll();
    this.#storageRest?.cancel();
    // First, since a filling under way still reads the database.
    await this.#filled;
    this.#retry?.cancel();
    await Promise.all([...this.#running.values()].map(({ done }) => done));
  }

  /**
   * Starts checks until every place is taken, once any earlier filling has
   * ended, so two never choose the same file. An earlier one still choosing
   * looks for requests again first. Checks that must not go on are stopped first,
   * also when no place is free.
   */
  #fillPlaces(): void {
    this.#fillings += 1;
    const filling = this.#fillings;
    this.#filled = this.#filled
      .then(async () => {
        // A later one waits behind this one and would only do the same again.
        if (filling !== this.#fillings) return;
        this.#filling = { isStopped: false };
        await this.#stopUnwanted();
        while (this.#mayStart()) {
          const target = await this.#findNext();
          if (target === undefined) return;
          // Asked again after the wait: a channel, a scan or a shutdown may have
          // begun. The file left the order as it was chosen, so it is put back:
          // nothing else would do so once the channel stops.
          if (!this.#mayStart()) {
            this.#left.putOutOfDate();
            return;
          }
          // One found just before a pause is found again once it ends.
          if (this.#isPaused && !target.runsWhilePaused) continue;
          this.#start(target);
          // A resume may fill every place, each after reading all requests.
          await yieldToEventLoop();
        }
      })
      .catch((err: unknown) => {
        // Only storage can fail here. The files stay for the next look.
        this.#restStorage();
        this.#options.log.error({ err }, "Looking for breaks failed");
      });
  }

  /**
   * Stops what is under way that nobody wants any more, giving tries back:
   * checks of files that are no shows now, whose requests then end at their
   * turn, and measuring of files that are neither a clip nor in a bucket now.
   */
  async #stopUnwanted(): Promise<void> {
    const { breaks } = this.#options;
    // Taken first: an item's next check, begun during the wait, began as wanted.
    const running = [...this.#running.values()];
    const checks = running.filter(({ target }) => !target.isLoudnessOnly);
    if (checks.length > 0) {
      const nonShows = await breaks.findNonShows(
        checks.map(({ target }) => target.mediaItemId),
      );
      for (const { target, calledOff } of checks) {
        if (nonShows.has(target.mediaItemId)) calledOff.abort();
      }
    }
    for (const { target, calledOff } of running) {
      if (!target.isLoudnessOnly) continue;
      const wanted = await breaks.findUnmeasuredTarget(target.mediaItemId);
      if (wanted === undefined) calledOff.abort();
    }
  }

  /**
   * Whether a check may start now. Once one could not be stored, the filling
   * that started it starts no more: they would most likely fail the same way.
   */
  #mayStart(): boolean {
    return (
      !this.#closing &&
      !this.#filling.isStopped &&
      this.#running.size < this.#placeCount() &&
      !this.#options.isScanning()
    );
  }

  /**
   * How many files may be checked at once now. It is asked as each check would
   * start, so the first to end once no channel is on the air fills the other
   * places again.
   */
  #placeCount(): number {
    const { maxRunning, isOnAir } = this.#options;
    return isOnAir() ? Math.min(maxRunning, MAX_RUNNING_ON_AIR) : maxRunning;
  }

  /**
   * Finds the file to check next: one the owner wants at once, one to measure, a
   * requested one, or the first one left. Gives up when no check may start any
   * more, since looking can take a while.
   */
  async #findNext(): Promise<BreakCheckTarget | undefined> {
    const { breaks, channelsWithCommercials, now } = this.#options;
    /**
     * The fillings when requests were last searched for, the time, and when the
     * next retry is due, which may be a requested one.
     */
    let searched:
      { fillings: number; at: number; nextRetryAt: number } | undefined;
    while (this.#mayStart()) {
      // Read first, so a change during any wait below is noticed.
      const fillings = this.#fillings;
      // Searching reads every request, so not before every file passed over.
      if (searched?.fillings !== fillings || now() >= searched.nextRetryAt) {
        const at = now();
        const requested = await breaks.findNextRequested({
          channelIds: await channelsWithCommercials(),
          exceptIds: [
            ...this.#running.keys(),
            ...this.#resting.uncheckableIds(),
          ],
          unreadableRootIds: this.#roots.restingIds(),
          isPaused: this.#isPaused,
          now: at,
        });
        if (requested === "passed_over") {
          await yieldToEventLoop();
          continue;
        }
        if (requested?.runsWhilePaused) return requested;
        const unmeasured = this.#isPaused
          ? undefined
          : await this.#findUnmeasured();
        // The owner may want another file at once, or a pause by now.
        if (fillings !== this.#fillings) {
          await yieldToEventLoop();
          continue;
        }
        const target = unmeasured ?? requested;
        if (target !== undefined) return target;
        const nextRetryAt = (await breaks.findNextRetryAt(at)) ?? Infinity;
        searched = { fillings, at, nextRetryAt };
      }

      if (this.#isPaused) {
        // Nothing else may start. Whatever changes that fills the places again.
        await this.#awaitNextRetry(searched.at);
        return undefined;
      }

      const left = await this.#left.read();
      // One being checked stays listed, in case its file changes meanwhile.
      const index = left.files.findIndex(
        ({ mediaItemId: id }) =>
          !this.#running.has(id) && !this.#resting.isUncheckable(id),
      );
      const id = index < 0 ? undefined : left.files[index]?.mediaItemId;
      const target =
        id === undefined ? undefined : await breaks.findLeft(id, now());
      // Chosen only if nothing changed meanwhile: a request may go first now, or
      // the list be out of date. The file then keeps its place in the list.
      if (
        fillings === this.#fillings &&
        now() < searched.nextRetryAt &&
        this.#left.isCurrent(left)
      ) {
        if (id === undefined) {
          await this.#awaitNextRetry(Math.min(searched.at, left.workedOutAt));
          return undefined;
        }
        left.files.splice(index, 1);
        if (target !== undefined) return target;
      }
      // Thousands of files in a row may need no check any more, and passing
      // over them must not hold up the server.
      await yieldToEventLoop();
    }
    return undefined;
  }

  /** Finds a file to measure, passing over what no check can reach or has now. */
  #findUnmeasured(): Promise<BreakCheckTarget | undefined> {
    const isOutOfReach = this.#outOfReach();
    return this.#unmeasured.next(
      (file) => this.#running.has(file.mediaItemId) || isOutOfReach(file),
    );
  }

  /**
   * Whether a pause has any measuring to hold back. One under way counts by
   * itself, since the list may have been made before its file was in it.
   */
  #hasLoudnessLeft(): boolean {
    return (
      this.#isMeasuringLoudness() ||
      this.#unmeasured.hasLeft(this.#outOfReach())
    );
  }

  /** Whether a file is being measured now, as one may be beside a media scan. */
  #isMeasuringLoudness(): boolean {
    return [...this.#running.values()].some(
      ({ target }) => target.isLoudnessOnly,
    );
  }

  /** Tells which files cannot be measured until something about them changes. */
  #outOfReach(): (file: UnmeasuredFile) => boolean {
    const unreadableRootIds = this.#roots.restingIds();
    return ({ mediaItemId, mediaRootId }) =>
      this.#resting.isUnmeasurable(mediaItemId) ||
      unreadableRootIds.includes(mediaRootId);
  }

  /**
   * Looks again in a while, since nothing else may happen before then. More
   * failures meanwhile neither add a timer nor put it off.
   */
  #restStorage(): void {
    if (this.#closing || this.#storageRest?.active) return;
    this.#storageRest = this.#options.timers.setTimeout(
      () => this.#wake(),
      STORAGE_REST_MS,
    );
  }

  /**
   * Looks again once the next retry is due, since nothing else may happen
   * before then. `after` is when the retries due were last looked for.
   */
  async #awaitNextRetry(after: number): Promise<void> {
    const { breaks, now, timers } = this.#options;
    const dueAt = await breaks.findNextRetryAt(after);
    this.#retry?.cancel();
    this.#retry =
      dueAt === undefined
        ? undefined
        : timers.setTimeout(
            () => this.#wake(),
            // One that ends too early finds nothing due and is set again.
            Math.min(Math.max(0, dueAt - now()), LONGEST_TIMER_MS),
          );
  }

  /** Whether FFmpeg is known to have started on a check. */
  #isDecoding({ decodingSince }: RunningCheck): boolean {
    return (
      decodingSince !== undefined &&
      this.#options.now() - decodingSince >= STARTED_AFTER_MS
    );
  }

  /** Whether FFmpeg could not be started and has not been seen to start since. */
  #isFfmpegUnavailable(): boolean {
    return (
      this.#cannotUseFfmpeg &&
      ![...this.#running.values()].some((check) => this.#isDecoding(check))
    );
  }

  /** Remembers that FFmpeg started on a check, once the check itself has ended. */
  #noteFfmpegStarted({ target }: RunningCheck): void {
    this.#cannotUseFfmpeg = false;
    if (isUnasked(target)) this.#hasStartedUnasked = true;
  }

  /** Takes a place for one file's check and leaves it running. */
  #start(target: BreakCheckTarget): void {
    const check: RunningCheck = {
      target,
      startedAt: this.#options.now(),
      filling: this.#filling,
      calledOff: new AbortController(),
      isAskedAgain: false,
      runsWhilePaused: target.runsWhilePaused,
      done: Promise.resolve(),
    };
    this.#running.set(target.mediaItemId, check);
    check.done = this.#run(check);
  }

  /** Runs one check to its end, then gives its place to the next file. */
  async #run(check: RunningCheck): Promise<void> {
    const { mediaItemId } = check.target;
    try {
      if (check.target.isLoudnessOnly) {
        await this.#measure(check);
        // Nothing else would take it off the list while a media scan runs. One
        // that was called off has its turn again.
        if (!check.calledOff.signal.aborted) {
          await this.#unmeasured.dropIfDone(mediaItemId);
        }
      } else await this.#check(check);
      this.#end(check);
      this.#fillPlaces();
    } catch (err) {
      // Storage failed, or FFmpeg could not be started. The place stays empty
      // until another check ends well or the next look. After storage failed,
      // that passes this file over: taken first again, it would be decoded over
      // and over and hold up the others. One FFmpeg could not be started for was
      // not decoded, and the others would fare the same, so it keeps its turn.
      check.filling.isStopped = true;
      this.#restStorage();
      // One that was called off was not decoded, and starts over as it should.
      if (!check.calledOff.signal.aborted && !isStartFailure(err)) {
        this.#resting.add(mediaItemId, "not_made");
      }
      this.#end(check);
      this.#options.log.error(
        { err, mediaItemId },
        "A check could not be made, or not be stored",
      );
    }
  }

  /** Gives up an ended check's place, and has what it left behind read. */
  #end({ target, calledOff }: RunningCheck): void {
    const { mediaItemId, isLoudnessOnly } = target;
    this.#running.delete(mediaItemId);
    // Break Finder lists no measuring, so there is nothing to read again.
    if (isLoudnessOnly) return;
    // It left the order as it started, and waits in it again.
    if (calledOff.signal.aborted) this.#left.putOutOfDate();
    this.#watcher?.itemChanged(mediaItemId);
  }

  /**
   * Checks the file and saves how it went. Its try is given back unless that
   * was saved: a check that was called off, was not needed, or could not be
   * stored says nothing about the file, nor does one whose file or media root
   * could not be reached, or that FFmpeg could not be started for. A request
   * then stays for its own turn.
   */
  async #check(check: RunningCheck): Promise<void> {
    const { breaks, now } = this.#options;
    const { target } = check;
    await this.#checkTries.run(target, async () => {
      const end = await this.#lookThrough(check, this.#options.detect);
      if (end === undefined) return false;
      if (end.kind === "failed") {
        this.#options.log.warn(
          { err: end.error, mediaItemId: target.mediaItemId },
          "Looking for breaks in a file failed",
        );
      }
      await breaks.finish(target, end, now(), () => check.isAskedAgain);
      return true;
    });
  }

  /**
   * Counts a try of measuring a file. One given up is logged, since nothing on
   * the screen tells of a clip that ended the server.
   */
  async #startMeasuring(target: BreakCheckTarget): Promise<boolean> {
    const { breaks, now, log } = this.#options;
    const start = await breaks.startMeasuring(target, now());
    if (start === "given_up") {
      log.warn(
        { mediaItemId: target.mediaItemId },
        "A file is left unmeasured until it changes: the server ended during every try to measure how loud it is",
      );
    }
    return start === "started";
  }

  /**
   * Measures one file and stores its loudness, or that it has none: one that
   * fails is left alone until it changes. One that was called off, could not be
   * reached or was replaced on the disk stays listed, its try given back, since
   * the cataloged version was not heard and may come back.
   */
  async #measure(check: RunningCheck): Promise<void> {
    const { breaks, measureLoudness, now, log } = this.#options;
    const { target } = check;
    await this.#measureTries.run(target, async () => {
      const end = await this.#lookThrough(check, measureLoudness);
      if (end === undefined) return false;
      if (end.kind === "file_changed") {
        // A media scan may have read the new file since, so it goes again then.
        if (!check.isAskedAgain) {
          this.#resting.add(target.mediaItemId, "replaced");
        }
        return false;
      }
      if (end.kind === "failed") {
        log.warn(
          { err: end.error, mediaItemId: target.mediaItemId },
          "Measuring how loud a file is failed",
        );
      }
      const loudnessLufs = end.kind === "found" ? end.found.loudnessLufs : null;
      await breaks.saveLoudness(target, loudnessLufs, end.stamp, now());
      return true;
    });
  }

  /**
   * Opens the file for one check. Undefined says nothing about the file: the
   * check was called off or not needed, or the file or its media root could not
   * be reached. Rejects when FFmpeg or ffprobe does not work, which ends the filling
   * as failing storage does: it would most likely go wrong for every file.
   */
  async #lookThrough<Found>(
    check: RunningCheck,
    decode: (
      ...run: [
        ...Parameters<Parameters<typeof checkFile<Found>>[2]["decode"]>,
        onRunFailed: () => void,
      ]
    ) => Promise<Found | undefined>,
  ): Promise<BreakCheckOutcome<Found> | undefined> {
    const { breaks, readChapters, timers, now } = this.#options;
    const { target, calledOff } = check;
    const end = await checkFile<Found>(target, calledOff.signal, {
      decode: async (...file) => {
        const startedAt = now();
        check.decodingSince = startedAt;
        try {
          return await decode(...file, () => {
            // Finding out whose fault it was may outlast the three seconds, and
            // the time would then count for an FFmpeg that is long gone.
            if (!this.#isDecoding(check)) check.decodingSince = undefined;
          });
        } catch (error) {
          // The drive may be slow to answer yet, and it does not run meanwhile.
          check.decodingSince = isStartFailure(error) ? undefined : startedAt;
          throw error;
        }
      },
      readChapters,
      timers,
      roots: this.#roots,
      saveChapters: (id, chapters) => breaks.saveChapters(id, chapters),
    });
    // Also of one called off, or the repair would be forgotten with it. Only a
    // decode that ended by itself proves it sooner.
    const hasStarted = calledOff.signal.aborted
      ? this.#isDecoding(check)
      : check.decodingSince !== undefined;
    if (hasStarted) this.#noteFfmpegStarted(check);
    if (
      calledOff.signal.aborted ||
      end.kind === "not_needed" ||
      end.kind === "root_unreadable"
    ) {
      return undefined;
    }
    if (end.kind === "file_missing") {
      // It may be back since, so it is looked for once more first.
      if (!check.isAskedAgain) this.#resting.add(target.mediaItemId, "missing");
      return undefined;
    }
    if (end.kind === "failed" && isStartFailure(end.error)) {
      this.#cannotUseFfmpeg = true;
      // The file left the order as it started, and stays in line.
      this.#left.putOutOfDate();
      throw end.error;
    }
    return end;
  }
}

/** Whether a check looks for breaks in a file nobody asked for. */
function isUnasked({ isRequested, isLoudnessOnly }: BreakCheckTarget): boolean {
  return !isRequested && !isLoudnessOnly;
}
