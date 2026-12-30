import type { ScheduledTask, TimerScheduler } from "@krazitv/signal";

/**
 * How long files are left alone. Nothing else may notice that a missing one is
 * back unchanged, or that what stopped a check of the other kind has passed.
 */
const REST_MS = 60 * 60_000;

/**
 * Why a file rests: it is not on the disk, or its check could not be made for a
 * reason that is no fault of the file, such as storage that failed.
 */
type RestReason = "missing" | "not_made";

/**
 * The files the checks for breaks pass over for now, though their media root
 * can be read. They are known only here, so a restart forgets them. One timer
 * serves them all, so one that joins late may rest less than the full time.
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

  /** Whether the checks pass over a file. */
  has(mediaItemId: string): boolean {
    return this.#reasons.has(mediaItemId);
  }

  /** Every file the checks pass over. */
  ids(): string[] {
    return [...this.#reasons.keys()];
  }

  /** Those that are not on the disk, which the owner is told of. */
  missingIds(): Set<string> {
    return new Set(
      this.ids().filter((id) => this.#reasons.get(id) === "missing"),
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
