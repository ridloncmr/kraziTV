import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { BreakCheckTarget, UnmeasuredFile } from "../contracts.js";
import type { BreakScanRepository } from "../persistence/break-scan-repository.js";

/**
 * Keeps the list of files whose loudness is to be measured, so that the whole
 * catalog is not searched again as each one ends.
 */
export class UnmeasuredFiles {
  readonly #breaks: Pick<
    BreakScanRepository,
    "findUnmeasured" | "findUnmeasuredTarget"
  >;
  /** The files as last listed, kept until they are listed anew. */
  #files: UnmeasuredFile[] = [];
  #isOutOfDate = true;
  /** Counts what puts the list out of date. */
  #look = 0;

  // Reads through the repository, as everything else about the checks does.
  constructor(breaks: BreakScanRepository) {
    this.#breaks = breaks;
  }

  /** Has the files listed again before the next one is given. */
  putOutOfDate(): void {
    this.#look += 1;
    this.#isOutOfDate = true;
  }

  /**
   * Whether any file may still need measuring, going by the last list, so that
   * asking reads nothing.
   */
  hasLeft(isPassedOver: (file: UnmeasuredFile) => boolean): boolean {
    return this.#files.some((file) => !isPassedOver(file));
  }

  /**
   * Gives the first file that still needs measuring. It stays listed until it is
   * found to need none, so one whose measuring is called off has its turn again.
   */
  async next(
    isPassedOver: (file: UnmeasuredFile) => boolean,
  ): Promise<BreakCheckTarget | undefined> {
    for (;;) {
      const files = this.#isOutOfDate ? await this.#list() : this.#files;
      const index = files.findIndex((file) => !isPassedOver(file));
      const file = files[index];
      if (file === undefined) return undefined;
      const target = await this.#breaks.findUnmeasuredTarget(file.mediaItemId);
      if (target !== undefined) return target;
      files.splice(index, 1);
      // Many in a row may need none any more, which must not hold up the server.
      await yieldToEventLoop();
    }
  }

  /**
   * Takes a file off the list once it needs no measuring any more. It asks, since
   * a media scan may have read a new version while the old one was measured.
   */
  async dropIfDone(mediaItemId: string): Promise<void> {
    if ((await this.#breaks.findUnmeasuredTarget(mediaItemId)) !== undefined) {
      return;
    }
    // A new list, since `next` may be going through the old one by position.
    this.#files = this.#files.filter(
      (file) => file.mediaItemId !== mediaItemId,
    );
  }

  /** Lists the files anew, and keeps the list unless it is out of date already. */
  async #list(): Promise<UnmeasuredFile[]> {
    const look = this.#look;
    const files = await this.#breaks.findUnmeasured();
    if (look === this.#look) {
      this.#files = files;
      this.#isOutOfDate = false;
    }
    return files;
  }
}
