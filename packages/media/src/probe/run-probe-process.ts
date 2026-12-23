import {
  OutputTail,
  STDERR_TAIL_LIMIT_BYTES,
  terminateProcess,
  type ProcessExit,
  type ProcessSpawner,
  type ProcessSpawnRequest,
} from "@krazitv/process";

const STDOUT_LIMIT_BYTES = 1024 * 1024;
const TERMINATION_GRACE_MS = 5_000;

/** Why a probe stopped its child; the reason its `AbortController` aborts with. */
export type StopReason = "timed_out" | "cancelled" | "output_limit_exceeded";

/** What one closed child left behind. */
interface ProbeProcessOutput {
  exit: ProcessExit;
  stdout: Buffer;
  /** The newest stderr bytes, bounded. */
  stderrTail: Buffer;
}

/**
 * Runs one child of a probe with bounded output and settles only once it has
 * closed. Aborting `stop`, which must not have happened yet, terminates the
 * child, and so does too much stdout, by aborting `stop` itself. An abort keeps
 * its first reason, so later triggers never restart or relabel the stop.
 * Rejects only when the child could not be started.
 */
export async function runProbeProcess(
  spawner: ProcessSpawner,
  request: ProcessSpawnRequest,
  stop: AbortController,
): Promise<ProbeProcessOutput> {
  const child = spawner.spawn(request);

  const stdoutChunks: Buffer[] = [];
  let stdoutBytes = 0;
  const stderrTail = new OutputTail(STDERR_TAIL_LIMIT_BYTES);
  child.stdout.on("data", (chunk: Buffer) => {
    // Once stopping, keep draining the pipe but retain nothing.
    if (stop.signal.aborted) return;
    stdoutBytes += chunk.byteLength;
    if (stdoutBytes > STDOUT_LIMIT_BYTES) {
      stdoutChunks.length = 0;
      stop.abort("output_limit_exceeded" satisfies StopReason);
      return;
    }
    stdoutChunks.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => stderrTail.append(chunk));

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
