import type { FastifyBaseLogger } from "fastify";

import type { CatalogRemovalTarget } from "../catalog-removal/contracts.js";
import { checkFile, type FileCheckTools } from "./check-file.js";
import type {
  BreakCheckRequest,
  BreakCheckTarget,
  BreakEdit,
  BreakEditResult,
  ItemBreaks,
} from "./contracts.js";
import type { BreakScanRepository } from "./persistence/break-scan-repository.js";

interface BreakScanOptions extends FileCheckTools {
  breaks: BreakScanRepository;
  /** Whether a catalog scan of any root is running, which no check starts beside. */
  isScanning: () => boolean;
  now: () => number;
  log: Pick<FastifyBaseLogger, "warn" | "error">;
}

/** The check under way, from before its file is opened until it is saved. */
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
}

/**
 * Checks the files the owner asked for, one at a time and never starting one
 * while a catalog scan runs. Requests are stored, so one that a shutdown
 * interrupts starts over at the next boot.
 */
export class BreakScanService {
  readonly #options: BreakScanOptions;
  /** The check under way; undefined while none is. */
  #checking: RunningCheck | undefined;
  #closing = false;
  /** Settles once every look so far has; never rejects. */
  #settled: Promise<void> = Promise.resolve();

  // Every collaborator is injected so tests drive scans and the detector.
  constructor(options: BreakScanOptions) {
    this.#options = options;
  }

  /** Asks for one item to be checked, without waiting for the check. */
  async request(mediaItemId: string): Promise<BreakCheckRequest> {
    const { breaks, now } = this.#options;
    const result = await breaks.request(mediaItemId, now(), () => {
      if (this.#checking?.target.mediaItemId === mediaItemId) {
        this.#checking.isAskedAgain = true;
      }
    });
    if (result === "requested") this.lookAgain();
    return result;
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
    const isChecking = this.#checking?.target.mediaItemId === mediaItemId;
    return {
      ...breaks,
      request: !isRequested ? null : isChecking ? "checking" : "waiting",
    };
  }

  /**
   * Looks for requested files once the look under way, if any, has ended. Call
   * it whenever a check may have become possible: at boot, on a request, and
   * when a catalog scan ends.
   */
  lookAgain(): void {
    this.#settled = this.#settled
      .then(() => this.#checkRequested())
      .catch((err: unknown) => {
        // Only storage can fail here. The requests stay for the next look.
        this.#options.log.error({ err }, "Looking for breaks failed");
      });
  }

  /**
   * Stops the check under way when its item was just removed from the catalog,
   * so the next file need not wait for it. Call it once the removal has
   * committed, which already took the item's request.
   */
  stopRemoved(removed: CatalogRemovalTarget): void {
    if (this.#checking === undefined) return;
    const { mediaItemId, mediaRootId } = this.#checking.target;
    const isRemoved =
      "mediaRootId" in removed
        ? removed.mediaRootId === mediaRootId
        : removed.mediaItemIds.includes(mediaItemId);
    if (isRemoved) this.#callOff();
  }

  /**
   * Stops the check under way and waits for it, so the database can close
   * afterwards. A result being saved is saved whole.
   */
  async shutdown(): Promise<void> {
    this.#closing = true;
    this.#callOff();
    await this.#settled;
  }

  /** Ends the check under way, if any, without a result. */
  #callOff(): void {
    if (this.#checking === undefined) return;
    this.#checking.isCalledOff = true;
    this.#checking.stop.abort();
  }

  /** Checks requested files until none is left or a catalog scan starts. */
  async #checkRequested(): Promise<void> {
    while (this.#mayStart()) {
      const target = await this.#options.breaks.findNextRequested();
      // Asked again after the wait: a scan or shutdown may have begun.
      if (target === undefined || !this.#mayStart()) return;
      await this.#check(target);
    }
  }

  /** Whether a check may start now. */
  #mayStart(): boolean {
    return !this.#closing && !this.#options.isScanning();
  }

  /** Checks one file and saves how it went, unless the check was called off. */
  async #check(target: BreakCheckTarget): Promise<void> {
    const { breaks, now, log } = this.#options;
    const check: RunningCheck = {
      target,
      stop: new AbortController(),
      isCalledOff: false,
      isAskedAgain: false,
    };
    this.#checking = check;
    try {
      const outcome = await checkFile(target, check.stop, this.#options);
      if (check.isCalledOff) return;
      if (outcome.kind === "failed") {
        log.warn(
          { err: outcome.error, mediaItemId: target.mediaItemId },
          "Looking for breaks in a file failed",
        );
      }
      await breaks.finish(target, outcome, now(), () => check.isAskedAgain);
    } finally {
      this.#checking = undefined;
    }
  }
}
