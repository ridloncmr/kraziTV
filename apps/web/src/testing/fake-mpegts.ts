import { vi } from "vitest";
import type Mpegts from "mpegts.js";

type Listener = (...args: unknown[]) => void;

/**
 * Stands in for mpegts.js, whose player needs Media Source Extensions jsdom
 * lacks. It keeps the library's own event and error names and lets a test
 * raise what the real player raises. As the real one does, a destroyed
 * player raises nothing.
 */
export class FakeMpegts {
  readonly #listeners = new Map<string, Listener>();
  /** Whether `startBroadcast` has created and started a player. */
  loaded = false;

  /** The module `import("mpegts.js")` resolves to, over the real one's constants. */
  module(real: typeof Mpegts) {
    return {
      default: {
        Events: real.Events,
        ErrorTypes: real.ErrorTypes,
        ErrorDetails: real.ErrorDetails,
        getFeatureList: () => ({ mseLivePlayback: true }),
        createPlayer: () => ({
          on: (event: string, listener: Listener) =>
            this.#listeners.set(event, listener),
          attachMediaElement: vi.fn(),
          load: () => {
            this.loaded = true;
          },
          play: () => Promise.resolve(),
          destroy: () => this.#listeners.clear(),
        }),
      },
    };
  }

  /** Raises a player event, such as `error` with its type, detail, and info. */
  raise(event: string, ...args: unknown[]): void {
    this.#listeners.get(event)?.(...args);
  }

  /** Forgets the last player, between tests. */
  reset(): void {
    this.#listeners.clear();
    this.loaded = false;
  }
}

/** The one fake the player test's module mock hands out. */
export const fakeMpegts = new FakeMpegts();
