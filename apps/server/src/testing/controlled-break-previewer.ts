// Test-only break previewer whose previews settle when the test says so.
import type { BreakPreviewer } from "@krazitv/media";

type ClipStretch = Parameters<BreakPreviewer["clip"]>[1];

interface PendingPreview {
  path: string;
  /** The instant of a frame, or the stretch of a clip. */
  asked: number | ClipStretch;
  signal: AbortSignal;
  resolve(preview: Buffer): void;
  reject(error: unknown): void;
}

/**
 * Records every preview and leaves it pending until the test settles it. Like
 * `BreakPreviewer`, one whose signal aborts resolves with undefined.
 */
export class ControlledBreakPreviewer implements Pick<
  BreakPreviewer,
  "frame" | "clip" | "shutdown"
> {
  readonly started: PendingPreview[] = [];
  readonly #closing = new AbortController();

  /** Starts a pending frame. */
  frame(path: string, atMs: number, signal: AbortSignal) {
    return this.#start(path, atMs, signal);
  }

  /** Starts a pending clip. */
  clip(path: string, stretch: ClipStretch, signal: AbortSignal) {
    return this.#start(path, stretch, signal);
  }

  /** Rejects every pending preview, as stopping their FFmpeg does. */
  shutdown(): void {
    this.#closing.abort();
  }

  /** Records one preview and waits for the test, its caller, or shutdown. */
  #start(
    path: string,
    asked: PendingPreview["asked"],
    signal: AbortSignal,
  ): Promise<Buffer | undefined> {
    return new Promise((resolve, reject) => {
      this.started.push({ path, asked, signal, resolve, reject });
      const { signal: closing } = this.#closing;
      const stop = () => reject(new Error("The preview was stopped"));
      if (signal.aborted) resolve(undefined);
      if (closing.aborted) stop();
      signal.addEventListener("abort", () => resolve(undefined), {
        once: true,
      });
      closing.addEventListener("abort", stop, { once: true });
    });
  }
}
