/**
 * A promise settled from outside, at most once, whose owner can ask whether it
 * has been: a signal session's readiness and completion, or an outcome a test
 * scripts.
 */
export class Deferred<T> {
  readonly promise: Promise<T>;
  private resolvePromise!: (value: T | PromiseLike<T>) => void;
  private rejectPromise!: (reason?: unknown) => void;
  private settled = false;

  /** Captures the settle functions so the owner can settle the promise later. */
  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolvePromise = resolve;
      this.rejectPromise = reject;
    });
  }

  /** Resolves once; later calls are ignored so racing settle paths stay safe. */
  resolve(value: T): void {
    if (this.settled) return;
    this.settled = true;
    this.resolvePromise(value);
  }

  /** Rejects once; later calls are ignored so racing settle paths stay safe. */
  reject(reason: unknown): void {
    if (this.settled) return;
    this.settled = true;
    this.rejectPromise(reason);
  }

  /** Lets an owner refuse work once its outcome is fixed. */
  get isSettled(): boolean {
    return this.settled;
  }
}
