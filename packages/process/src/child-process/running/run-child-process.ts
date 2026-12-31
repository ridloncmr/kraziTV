import type { Readable } from "node:stream";

import type {
  ProcessExit,
  ProcessSpawner,
  ProcessSpawnRequest,
} from "../contracts.js";
import {
  OutputTail,
  STDERR_TAIL_LIMIT_BYTES,
} from "../diagnostics/output-tail.js";
import { terminateProcess } from "./terminate-process.js";

const DEFAULT_STDOUT_LIMIT_BYTES = 1024 * 1024;
const TERMINATION_GRACE_MS = 5_000;

/** Why a child was stopped; the reason its `AbortController` aborts with. */
export type StopReason = "timed_out" | "cancelled" | "output_limit_exceeded";

/** What one closed child left behind. */
interface ChildProcessOutput {
  exit: ProcessExit;
  stdout: Buffer;
  /** The newest stderr bytes, bounded. */
  stderrTail: Buffer;
}

export interface ChildProcessOptions {
  /**
   * Receives every complete or final stderr line as it arrives, for a report
   * too long for the retained tail. Lines are Latin-1, so match only ASCII.
   */
  onStderrLine?: (line: string) => void;
  /** How much stdout stops the child; 1 MiB unless its output is the result wanted. */
  stdoutLimitBytes?: number;
}

/**
 * Runs one child with bounded output and settles only once it has closed.
 * Aborting `stop`, which must not have happened yet, terminates the child, and
 * so does too much stdout, by aborting `stop` itself. An abort keeps its first
 * reason, so later triggers never restart or relabel the stop.
 * Rejects only when the child could not be started.
 */
export async function runChildProcess(
  spawner: ProcessSpawner,
  request: ProcessSpawnRequest,
  stop: AbortController,
  {
    onStderrLine,
    stdoutLimitBytes = DEFAULT_STDOUT_LIMIT_BYTES,
  }: ChildProcessOptions = {},
): Promise<ChildProcessOutput> {
  const child = spawner.spawn(request);

  const stdoutChunks: Buffer[] = [];
  let stdoutBytes = 0;
  const stderrTail = new OutputTail(STDERR_TAIL_LIMIT_BYTES);
  child.stdout.on("data", (chunk: Buffer) => {
    // Once stopping, keep draining the pipe but retain nothing.
    if (stop.signal.aborted) return;
    stdoutBytes += chunk.byteLength;
    if (stdoutBytes > stdoutLimitBytes) {
      stdoutChunks.length = 0;
      stop.abort("output_limit_exceeded" satisfies StopReason);
      return;
    }
    stdoutChunks.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => stderrTail.append(chunk));
  if (onStderrLine !== undefined) forEachLine(child.stderr, onStderrLine);

  // Closure is awaited below, so the termination result is not needed.
  const terminate = (): void => {
    void terminateProcess(child, { graceMs: TERMINATION_GRACE_MS });
  };
  stop.signal.addEventListener("abort", terminate, { once: true });
  try {
    const exit = await child.exited;
    return {
      exit,
      stdout: Buffer.concat(stdoutChunks),
      stderrTail: stderrTail.bytes(),
    };
  } finally {
    stop.signal.removeEventListener("abort", terminate);
  }
}

/** Splits a stream into lines; one byte per character, so no chunk can split one. */
function forEachLine(stream: Readable, onLine: (line: string) => void): void {
  let unfinished = "";
  stream.on("data", (chunk: Buffer) => {
    const lines = (unfinished + chunk.toString("latin1")).split(/\r?\n/);
    unfinished = lines.pop() ?? "";
    lines.forEach(onLine);
  });
  stream.on("end", () => {
    if (unfinished !== "") onLine(unfinished);
  });
}
