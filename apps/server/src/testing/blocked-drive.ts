// Test-only stand-in for a drive that stops answering; production code must never import this module.
import { execFileSync } from "node:child_process";
import { closeSync, constants, open, openSync } from "node:fs";
import { join } from "node:path";

/**
 * Holds real file threads, as calls on a dead network drive do: each opens a
 * FIFO nobody writes to, which blocks its thread until `answer`. Needs
 * `mkfifo`, so suites that use it skip Windows.
 */
export class BlockedDrive {
  readonly #fifo: string;
  /** Calls holding, or waiting for, a file thread now. */
  held = 0;
  maxHeld = 0;

  // The FIFO must not exist yet; the directory must outlive `answer`.
  constructor(directory: string) {
    this.#fifo = join(directory, "blocked-drive");
    execFileSync("mkfifo", [this.#fifo]);
  }

  /** Makes one call that takes a file thread and keeps it until `answer`. */
  hold(): Promise<void> {
    this.held += 1;
    this.maxHeld = Math.max(this.maxHeld, this.held);
    return new Promise((resolve) => {
      open(this.#fifo, constants.O_RDONLY, (_error, descriptor) => {
        this.held -= 1;
        if (descriptor !== undefined) closeSync(descriptor);
        resolve();
      });
    });
  }

  /** Answers every call held so far, without needing a file thread itself. */
  async answer(): Promise<void> {
    // Being a writer too, it opens at once and lets every reader open.
    const writer = openSync(this.#fifo, constants.O_RDWR);
    while (this.held > 0) await new Promise((resolve) => setImmediate(resolve));
    closeSync(writer);
  }
}
