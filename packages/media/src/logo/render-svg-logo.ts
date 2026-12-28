import { fileURLToPath } from "node:url";

import { NodeProcessSpawner, type ProcessSpawner } from "@krazitv/process";

import { describeFailedExit } from "../child-process/describe-failed-exit.js";
import { runChildProcess } from "../child-process/run-child-process.js";
import { withinBudget } from "../child-process/within-budget.js";
import { LogoRefusedError, type LogoRefusal } from "./logo-refused-error.js";

const RENDERER_PATH = fileURLToPath(
  new URL("./render-svg-child.js", import.meta.url),
);
const RENDER_TIMEOUT_MS = 10_000;
// How much longer the child lets itself live, so that while this process runs,
// its own timeout comes first even when it is busy.
const CHILD_EXTRA_LIFETIME_MS = 5_000;
// Above the largest picture, 1024 by 1024 at four bytes a pixel, in base64.
const OUTPUT_LIMIT_BYTES = 8 * 1024 * 1024;

interface SvgRenderOptions {
  /** Positive whole-millisecond budget for one drawing. */
  timeoutMs?: number;
  /** Stops the drawing, which then rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Starts the renderer; replaced only by tests. */
  spawner?: ProcessSpawner;
}

/** What the child writes, once, with the PNG in base64. */
type RenderOutcome = { png: string } | { refusal: LogoRefusal };

/**
 * Draws an untrusted SVG as a PNG, its longest side 1024 pixels and its
 * transparency kept. Nothing outside the file is read: other files, addresses,
 * and fonts are left out, and so is text, which needs a font.
 *
 * A small SVG can ask for hours of drawing, and a crash in the renderer ends
 * the process it runs in, so the work happens in a child process that is
 * stopped when its time runs out. Never settles while that child is running. If
 * this process dies first, the child ends itself a few seconds after its time.
 * Rejects with a `LogoRefusedError` when the picture cannot be a logo, and
 * with another error when the renderer itself failed.
 */
export async function renderSvgLogo(
  svg: Uint8Array,
  {
    timeoutMs = RENDER_TIMEOUT_MS,
    signal,
    spawner = new NodeProcessSpawner(),
  }: SvgRenderOptions = {},
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  return withinBudget(timeoutMs, signal, async (stop) => {
    const { exit, stdout, stderrTail } = await runChildProcess(
      spawner,
      {
        command: process.execPath,
        args: [RENDERER_PATH, String(timeoutMs + CHILD_EXTRA_LIFETIME_MS)],
        input: svg,
      },
      stop,
      { stdoutLimitBytes: OUTPUT_LIMIT_BYTES },
    );
    signal?.throwIfAborted();
    if (stop.signal.reason === "timed_out") {
      throw new LogoRefusedError("too_complex");
    }
    const failure = stop.signal.aborted
      ? "The SVG renderer wrote too much"
      : describeFailedExit("The SVG renderer", exit, stderrTail);
    if (failure !== undefined) throw new Error(failure);

    const outcome = JSON.parse(stdout.toString("utf8")) as RenderOutcome;
    if ("refusal" in outcome) throw new LogoRefusedError(outcome.refusal);
    return Buffer.from(outcome.png, "base64");
  });
}
