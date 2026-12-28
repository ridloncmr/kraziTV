/** How long one caller is ready to wait for a place. */
interface PlaceOptions {
  /** Ends the wait for a place. A call already made is always waited out. */
  signal?: AbortSignal;
  /**
   * For a caller that can do without the answer: gives up on a place after
   * this long, or at once while no place has come free since the last caller
   * gave up. Without it the caller waits until the signal aborts.
   */
  maxWaitMs?: number;
}

/**
 * Limits the file calls under way on media drives. Node makes them on a few
 * threads that logins, web pages and lookups share, and one on a dead drive
 * holds its thread until the drive answers, whoever has stopped waiting. So a
 * place comes free only when its call has really settled.
 */
export class DriveCallLimit {
  readonly #limit: number;
  /** Waiting callers in order; each is told once a place is its own. */
  readonly #queue: (() => void)[] = [];
  #held = 0;
  /** Whether a caller gave up on a place and none has come free since. */
  #jammed = false;

  // One instance must serve the whole process for its limit to mean anything.
  constructor(limit: number) {
    this.#limit = limit;
  }

  /**
   * Makes one file call once there is a place for it, and settles as it does.
   * `call` must never have two file system requests under way, or it holds more
   * threads than its place stands for. Rejects without calling if no place came.
   */
  async run<T>(call: () => Promise<T>, options: PlaceOptions = {}): Promise<T> {
    await this.#takePlace(options);
    try {
      // The signal may have aborted just as the place came free.
      options.signal?.throwIfAborted();
      return await call();
    } finally {
      this.#leavePlace();
    }
  }

  /** Resolves once this caller holds a place, in the order callers asked. */
  #takePlace({ signal, maxWaitMs }: PlaceOptions): Promise<void> {
    if (this.#held < this.#limit) {
      this.#held += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const giveUp = (reason: unknown) => {
        this.#queue.splice(this.#queue.indexOf(start), 1);
        stopWaiting();
        reject(reason);
      };
      const onAbort = () => giveUp(signal?.reason);
      const onTimeout = () => {
        this.#jammed = true;
        giveUp(new Error("No media drive answered in time"));
      };
      const start = () => {
        stopWaiting();
        resolve();
      };
      const timer =
        maxWaitMs === undefined
          ? undefined
          : setTimeout(onTimeout, this.#jammed ? 0 : maxWaitMs);
      const stopWaiting = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      this.#queue.push(start);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  /** Hands the place to the longest waiting caller, or frees it. */
  #leavePlace(): void {
    this.#jammed = false;
    const next = this.#queue.shift();
    if (next === undefined) this.#held -= 1;
    else next();
  }
}

/**
 * Node has four file threads unless told otherwise, so three always leave one
 * for the rest of the server.
 */
export const MAX_DRIVE_CALLS = 3;

/** The limit every scan, look, and folder picker shares. */
export const mediaDriveCalls = new DriveCallLimit(MAX_DRIVE_CALLS);
