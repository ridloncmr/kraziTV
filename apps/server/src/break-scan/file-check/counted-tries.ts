import type { BreakCheckTarget } from "../contracts.js";

/** Where the tries of one kind of work are stored. */
interface TryStore {
  /** Counts a try, and answers whether to go on. */
  start: (target: BreakCheckTarget) => Promise<boolean>;
  giveBack: (mediaItemId: string) => Promise<void>;
}

/**
 * Counts a try of a file for as long as work on it runs, so that a file which
 * ends the server has used one up. Work that says nothing about its file gives
 * the try back.
 */
export class CountedTries {
  readonly #store: TryStore;
  /**
   * The files whose try is still counted as giving it back failed too. Two of
   * those would give the file up.
   */
  readonly #owed = new Set<string>();

  // One store each for checks and for measuring, whose tries are apart.
  constructor(store: TryStore) {
    this.#store = store;
  }

  /**
   * Runs `work` unless the file may not be tried. It answers whether it stored
   * how it went; if not, or if it rejects, the try is given back.
   */
  async run(
    target: BreakCheckTarget,
    work: () => Promise<boolean>,
  ): Promise<void> {
    const { mediaItemId } = target;
    if (this.#owed.has(mediaItemId)) await this.#giveBack(mediaItemId);
    if (!(await this.#store.start(target))) return;
    let isStored = false;
    try {
      isStored = await work();
    } finally {
      if (!isStored) await this.#giveBack(mediaItemId);
    }
  }

  /** Gives back a try, which stays owed until that is stored. */
  async #giveBack(mediaItemId: string): Promise<void> {
    this.#owed.add(mediaItemId);
    await this.#store.giveBack(mediaItemId);
    this.#owed.delete(mediaItemId);
  }
}
