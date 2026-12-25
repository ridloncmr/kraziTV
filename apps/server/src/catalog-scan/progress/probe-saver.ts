import type { SavedProbe } from "./saved-probe-repository.js";

/**
 * Probes per write: few enough that a crash loses seconds of work, and enough
 * that saving stays a tiny share of a scan.
 */
export const SAVED_PROBE_BATCH = 25;

/**
 * Saves one scan's probe results in batches as they settle. Saving is a
 * convenience for the next scan, so a failed write is reported and never
 * stops this one.
 */
export class ProbeSaver {
  readonly #save: (probes: readonly SavedProbe[]) => Promise<void>;
  readonly #onFailure: (error: unknown) => void;
  #pending: SavedProbe[] = [];
  #writes: Promise<void> = Promise.resolve();

  /** `onFailure` must not throw; it runs once per batch that was not saved. */
  constructor(
    save: (probes: readonly SavedProbe[]) => Promise<void>,
    onFailure: (error: unknown) => void,
  ) {
    this.#save = save;
    this.#onFailure = onFailure;
  }

  /** Queues one result without making its probe wait for the write. */
  add(probe: SavedProbe): void {
    this.#pending.push(probe);
    if (this.#pending.length >= SAVED_PROBE_BATCH) void this.flush();
  }

  /**
   * Writes what is queued and resolves once every write so far has settled.
   * The scan awaits it before it moves on or ends, so no write outlives the
   * job or lands after the commit that deletes saved results.
   */
  flush(): Promise<void> {
    const batch = this.#pending;
    this.#pending = [];
    if (batch.length > 0) {
      this.#writes = this.#writes
        .then(() => this.#save(batch))
        .catch(this.#onFailure);
    }
    return this.#writes;
  }
}
