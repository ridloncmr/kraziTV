import type { BreakScanRepository } from "../persistence/break-scan-repository.js";
import type { FileLeft } from "./sort-by-airtime.js";

/**
 * How long the files left stay in the order worked out for them when nothing
 * that is known to change it happens. Short enough to follow a schedule that
 * grows without a change to programming.
 */
const ORDER_LIFETIME_MS = 60 * 60_000;
/**
 * How long an order is kept even if a retry has come due or a program started
 * since. Whatever failed together is due together, one file after another, and
 * reading a large library's programming for each would keep the server busy.
 */
const SHORTEST_ORDER_MS = 60_000;

/** The files to check unasked, as last worked out. */
export interface FilesLeft {
  /** In the order to check them; each leaves as its turn comes. */
  files: FileLeft[];
  workedOutAt: number;
  /** The look it was worked out for; a later one makes it out of date. */
  look: number;
  /** The media roots that could not be read then, whose files it leaves out. */
  unreadableRootIds: readonly string[];
  /** When the first failed file it leaves out is due its retry, if any is. */
  nextRetryAt: number;
}

interface FilesLeftOrderOptions {
  breaks: Pick<BreakScanRepository, "findFilesLeft" | "findNextRetryAt">;
  /** The channels whose shows are checked without the owner asking. */
  channelsWithCommercials: () => Promise<readonly string[]>;
  /** The media roots that cannot be read now. */
  unreadableRootIds: () => readonly string[];
  now: () => number;
}

/**
 * Keeps the one order in which files are checked unasked. The checks take their
 * files from it and Break Finder shows it, so the two cannot disagree.
 */
export class FilesLeftOrder {
  readonly #options: FilesLeftOrderOptions;
  #last: FilesLeft | undefined;
  /** The one reading under way, which everyone who asks meanwhile waits for. */
  #working: Promise<void> | undefined;
  /** Counts what puts the order out of date. */
  #look = 0;

  // The time and the drives are injected so tests drive both.
  constructor(options: FilesLeftOrderOptions) {
    this.#options = options;
  }

  /** Has the order worked out again before anyone is given it. */
  putOutOfDate(): void {
    this.#look += 1;
  }

  /** Gives the files left, worked out again once they may be out of date. */
  async read(): Promise<FilesLeft> {
    for (;;) {
      const last = this.#last;
      if (
        last !== undefined &&
        this.isCurrent(last) &&
        !isOverdue(last, this.#options.now())
      ) {
        return last;
      }
      this.#working ??= this.#workOut().finally(() => {
        this.#working = undefined;
      });
      await this.#working;
    }
  }

  /**
   * Whether nothing has put an order out of date. A media root that has stopped
   * answering since does: passing over its files one by one could take minutes.
   */
  isCurrent({ look, unreadableRootIds }: FilesLeft): boolean {
    return (
      look === this.#look &&
      this.#options
        .unreadableRootIds()
        .every((id) => unreadableRootIds.includes(id))
    );
  }

  /** Works the order out from the catalog and the schedules. */
  async #workOut(): Promise<void> {
    const { breaks, channelsWithCommercials, now } = this.#options;
    // Read first, so a look asked for meanwhile puts this order out of date.
    const look = this.#look;
    const unreadableRootIds = this.#options.unreadableRootIds();
    const workedOutAt = now();
    const files = await breaks.findFilesLeft(
      await channelsWithCommercials(),
      workedOutAt,
      unreadableRootIds,
    );
    // A file that fails later is due after this order's lifetime.
    const nextRetryAt = (await breaks.findNextRetryAt(workedOutAt)) ?? Infinity;
    this.#last = { files, workedOutAt, look, unreadableRootIds, nextRetryAt };
  }
}

/** Whether time alone may have changed an order. */
function isOverdue(
  { files, workedOutAt, nextRetryAt }: FilesLeft,
  now: number,
): boolean {
  const age = now - workedOutAt;
  if (age < SHORTEST_ORDER_MS) return false;
  // The first one's airtime is the soonest, and it goes by a later one now.
  const nextAirsAt = files[0]?.nextAirsAt ?? Infinity;
  return age >= ORDER_LIFETIME_MS || nextRetryAt <= now || nextAirsAt <= now;
}
