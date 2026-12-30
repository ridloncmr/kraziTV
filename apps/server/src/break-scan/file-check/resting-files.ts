import type { ScheduledTask, TimerScheduler } from "@krazitv/signal";

/**
 * How long files are left alone. Nothing else may notice that a missing one is
 * back unchanged, or that what stopped a check of the other kind has passed.
 */
const REST_MS = 60 * 60_000;

/**
 * Why a file rests: it is not on the disk, its check could not be made for a
 * reason that is no fault of the file, such as storage that failed, or it was
 * found replaced on the disk as its loudness was to be measured. The last keeps
 * it only from being measured: a check for breaks tells the owner of it.
 */
type RestReason = "missing" | "not_made" | "replaced";

/**
 * The files left alone for now, for any of the reasons above, though their media
 * root can be read: checks for breaks pass over some, and measuring over all.
 * They are known only here, so a restart forgets them. One timer serves them all,
 * so one that joins late may rest less than the full time.
 */
export class RestingFiles {
  readonly #timers: TimerScheduler;
  readonly #onRested: () => void;
  readonly #reasons = new Map<string, RestReason>();
  /** Ends every rest; active while any file rests. */
  #end: ScheduledTask | undefined;

  // `onRested` has to release the files, as whatever else ends a rest does.
  constructor(timers: TimerScheduler, onRested: () => void) {
    this.#timers = timers;
    this.#onRested = onRested;
  }

  /** Whether measuring passes over a file, as it does over every resting one. */
  isUnmeasurable(mediaItemId: string): boolean {
    return this.#reasons.has(mediaItemId);
  }

  /** Whether the checks for breaks pass over a file. */
  isUncheckable(mediaItemId: string): boolean {
    const reason = this.#reasons.get(mediaItemId);
    return reason !== undefined && reason !== "replaced";
  }

  /** Every file the checks for breaks pass over. */
  uncheckableIds(): string[] {
    return [...this.#reasons.keys()].filter((id) => this.isUncheckable(id));
  }

  /** Those that are not on the disk, which the owner is told of. */
  missingIds(): Set<string> {
    return new Set(
      [...this.#reasons.keys()].filter(
        (id) => this.#reasons.get(id) === "missing",
      ),
    );
  }

  /** Leaves a file alone, without making those that already rest wait longer. */
  add(mediaItemId: string, reason: RestReason): void {
    this.#reasons.set(mediaItemId, reason);
    if (this.#end?.active) return;
    this.#end = this.#timers.setTimeout(this.#onRested, REST_MS);
  }

  /** Lets one file have its turn, since the owner asked for it. */
  release(mediaItemId: string): void {
    this.#reasons.delete(mediaItemId);
  }

  /** Lets every file have its turn, and leaves no timer behind. */
  releaseAll(): void {
    this.#reasons.clear();
    this.#end?.cancel();
  }
}
