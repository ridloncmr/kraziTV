import type { FileState } from "@krazitv/media";
import type { ScheduledTask, TimerScheduler } from "@krazitv/signal";
import type { FastifyBaseLogger } from "fastify";

import { unlessAborted } from "../../runtime/unless-aborted.js";
import type { BreakCheckTarget } from "../contracts.js";

/** Long enough for a sleeping disk to start; only a dead drive takes longer. */
const ANSWER_LIMIT_MS = 60_000;
/** How long an unreadable root is left alone before its files are tried again. */
const REST_MS = 10 * 60_000;

/** Where one file is, and on which root. */
type FileOnRoot = Pick<
  BreakCheckTarget,
  "path" | "mediaRootId" | "mediaRootPath"
>;

export interface MediaRootReadsOptions {
  /**
   * Reads one file's size and times as `readFileState` does: it never rejects,
   * and with `waitOutRead` settles only once a read under way has.
   */
  readState: (
    path: string,
    options: { signal: AbortSignal; waitOutRead: true },
  ) => Promise<FileState>;
  /** Rejects when a root's folder cannot be read or is empty, as an unmounted drive's is. */
  assertListed: (rootPath: string, signal: AbortSignal) => Promise<void>;
  timers: TimerScheduler;
  /** Called when a root has rested long enough to be tried again. */
  onRested: () => void;
  log: Pick<FastifyBaseLogger, "warn">;
}

/**
 * Asks media roots about their files for the checks for breaks, and remembers
 * the roots that cannot be read, so their files wait instead of failing. Each
 * root is asked one thing at a time: a call on a dead drive holds one of the
 * few file calls the whole server shares until the drive answers, so no root
 * may hold more than one.
 */
export class MediaRootReads {
  readonly #options: MediaRootReadsOptions;
  /** When each unreadable root may be tried again. */
  readonly #resting = new Map<string, ScheduledTask>();
  /** Settles once everything asked of a root so far has; never rejects. */
  readonly #underWay = new Map<string, Promise<void>>();

  // Every collaborator is injected so tests drive time and the drives.
  constructor(options: MediaRootReadsOptions) {
    this.#options = options;
  }

  /** The roots whose files must wait. */
  restingIds(): string[] {
    return [...this.#resting.keys()];
  }

  /**
   * Lets every root be tried again, since something may have changed. One that
   * still owes an answer stays, or it would hold a second file call. Answers
   * whether any was resting, so its files can be listed again.
   */
  release(): boolean {
    let isAnyReleased = false;
    for (const [rootId, rest] of this.#resting) {
      if (this.#underWay.has(rootId)) continue;
      rest.cancel();
      this.#resting.delete(rootId);
      isAnyReleased = true;
    }
    return isAnyReleased;
  }

  /** Cancels every timer, so none runs after a shutdown. */
  close(): void {
    for (const rest of this.#resting.values()) rest.cancel();
  }

  /**
   * Reads one file's size and time, with nulls when only that failed. Undefined
   * means its root gave no answer in time, or that `calledOff` was aborted.
   */
  async readStamp(
    file: FileOnRoot,
    calledOff: AbortSignal,
  ): Promise<FileState["stamp"] | undefined> {
    const state = await this.#ask(file, calledOff, (signal) =>
      this.#options.readState(file.path, { signal, waitOutRead: true }),
    );
    return state?.stamp;
  }

  /** Whether a file's root can be read, so a failure is the file's own. */
  async isReadable(file: FileOnRoot, calledOff: AbortSignal): Promise<boolean> {
    const answer = await this.#ask(file, calledOff, (signal) =>
      this.#options.assertListed(file.mediaRootPath, signal).then(
        () => ({ isListed: true }),
        () => ({ isListed: false }),
      ),
    );
    if (answer === undefined) return false;
    if (!answer.isListed && !calledOff.aborted) this.#rest(file);
    return answer.isListed;
  }

  /**
   * Makes one call on a root once its earlier ones have settled. Undefined
   * means the root rests, now or already, or that `calledOff` was aborted.
   * `call` must start nothing once its signal has aborted, and never reject.
   */
  async #ask<T>(
    file: FileOnRoot,
    calledOff: AbortSignal,
    call: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | undefined> {
    const { mediaRootId } = file;
    if (this.#resting.has(mediaRootId)) return undefined;
    const limit = new AbortController();
    const signal = AbortSignal.any([calledOff, limit.signal]);
    const timer = this.#options.timers.setTimeout(
      () => limit.abort(),
      ANSWER_LIMIT_MS,
    );
    const earlier = this.#underWay.get(mediaRootId) ?? Promise.resolve();
    const answer = earlier.then(() => call(signal));
    this.#track(mediaRootId, answer);
    try {
      return await unlessAborted(answer, signal);
    } catch (error) {
      if (!signal.aborted) throw error;
      if (!calledOff.aborted) this.#rest(file);
      return undefined;
    } finally {
      timer.cancel();
    }
  }

  /** Remembers that a root owes an answer until it gives it. */
  #track(rootId: string, answer: Promise<unknown>): void {
    const settled = answer
      .catch(() => {})
      .then(() => {
        if (this.#underWay.get(rootId) !== settled) return;
        this.#underWay.delete(rootId);
        // Its rest ended while it still owed this answer.
        if (this.#resting.get(rootId)?.active === false) {
          this.#options.onRested();
        }
      });
    this.#underWay.set(rootId, settled);
  }

  /** Leaves a root alone for a while; one resting already keeps its time. */
  #rest({ mediaRootId, mediaRootPath }: FileOnRoot): void {
    if (this.#resting.has(mediaRootId)) return;
    const { timers, onRested, log } = this.#options;
    this.#resting.set(mediaRootId, timers.setTimeout(onRested, REST_MS));
    log.warn(
      { mediaRootId, path: mediaRootPath },
      "A media root could not be read, so its files wait to be checked for breaks",
    );
  }
}
