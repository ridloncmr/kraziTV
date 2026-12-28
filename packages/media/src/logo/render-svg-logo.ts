import { Worker } from "node:worker_threads";

import { LogoRefusedError, type LogoRefusal } from "./logo-refused-error.js";

const RENDER_TIMEOUT_MS = 10_000;

/** What the worker posts, once; it throws only when the renderer is broken. */
type RenderOutcome = { png: Uint8Array } | { refusal: LogoRefusal };

/**
 * Draws an untrusted SVG as a PNG, its longest side 1024 pixels and its
 * transparency kept. Nothing outside the file is read: other files, addresses,
 * and fonts are left out, and so is text, which needs a font.
 *
 * A small SVG can ask for hours of drawing, so the work happens in a worker
 * thread that is stopped when its time runs out. Rejects with a
 * `LogoRefusedError` when the picture cannot be a logo.
 */
export async function renderSvgLogo(
  svg: Uint8Array,
  { timeoutMs = RENDER_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<Uint8Array> {
  const worker = new Worker(
    new URL("./render-svg-worker.js", import.meta.url),
    {
      workerData: svg,
    },
  );
  let timer: NodeJS.Timeout | undefined;
  try {
    const outcome = await new Promise<RenderOutcome>((resolve, reject) => {
      timer = setTimeout(() => resolve({ refusal: "too_complex" }), timeoutMs);
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", (code) =>
        reject(new Error(`The SVG renderer stopped with code ${code}`)),
      );
    });
    if ("refusal" in outcome) throw new LogoRefusedError(outcome.refusal);
    return outcome.png;
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}
