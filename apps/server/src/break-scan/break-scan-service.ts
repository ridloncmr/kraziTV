import {
  BreakDetectionError,
  type BreakDetection,
  type BreakDetectionFacts,
} from "@krazitv/media";
import type { FastifyBaseLogger } from "fastify";

import type {
  BreakCheckRequest,
  BreakCheckTarget,
  ItemBreaks,
} from "./contracts.js";
import type { BreakScanRepository } from "./persistence/break-scan-repository.js";

interface BreakScanOptions {
  breaks: BreakScanRepository;
  /**
   * Looks through one file at low priority, as `detectBreaks` does: undefined
   * means `stop` was aborted.
   */
  detect: (
    path: string,
    facts: BreakDetectionFacts,
    stop: AbortController,
  ) => Promise<BreakDetection | undefined>;
  /** Whether a catalog scan of any root is running, which no check starts beside. */
  isScanning: () => boolean;
  now: () => number;
  log: Pick<FastifyBaseLogger, "warn" | "error">;
}

/**
 * Checks the files the owner asked for, one at a time and never starting one
 * while a catalog scan runs. Requests are stored, so one that a shutdown
 * interrupts starts over at the next boot.
 */
export class BreakScanService {
  readonly #options: BreakScanOptions;
  /** The check under way; undefined while none is. */
  #checking: { mediaItemId: string; stop: AbortController } | undefined;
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
    const result = await breaks.request(mediaItemId, now());
    if (result === "requested") this.lookAgain();
    return result;
  }

  /** Describes one item's breaks, or returns undefined when it is not cataloged. */
  async read(mediaItemId: string): Promise<ItemBreaks | undefined> {
    const stored = await this.#options.breaks.read(mediaItemId);
    if (stored === undefined) return undefined;
    const { isRequested, ...breaks } = stored;
    const isChecking = this.#checking?.mediaItemId === mediaItemId;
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
   * Stops the check under way and waits for it, so the database can close
   * afterwards. A result being saved is saved whole.
   */
  async shutdown(): Promise<void> {
    this.#closing = true;
    this.#checking?.stop.abort();
    await this.#settled;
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

  /**
   * Checks one file and saves how it went. A check that shutdown stopped says
   * nothing about the file, so its request stays.
   */
  async #check(target: BreakCheckTarget): Promise<void> {
    const { breaks, detect, now, log } = this.#options;
    const { mediaItemId, path, facts } = target;
    const stop = new AbortController();
    this.#checking = { mediaItemId, stop };
    try {
      let found: BreakDetection | undefined;
      try {
        found = await detect(path, facts, stop);
      } catch (err) {
        if (this.#closing) return;
        log.warn({ err, mediaItemId }, "Looking for breaks in a file failed");
        await breaks.saveFailure(target, failureReason(err), now());
        return;
      }
      if (found !== undefined) {
        await breaks.saveFound(target, found, now());
      } else if (!this.#closing) {
        // Left waiting, the file would be checked again at once, forever.
        await breaks.saveFailure(target, "The check was cut short", now());
      }
    } finally {
      this.#checking = undefined;
    }
  }
}

/** The reason to store: only the detector's own errors are worded for it. */
function failureReason(error: unknown): string {
  return error instanceof BreakDetectionError
    ? error.message
    : "The check failed unexpectedly; see the server log";
}
