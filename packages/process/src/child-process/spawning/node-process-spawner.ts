import { spawn, spawnSync } from "node:child_process";
import { constants, setPriority } from "node:os";

import type {
  ProcessExit,
  ProcessSpawner,
  ProcessSpawnRequest,
  SpawnedProcess,
} from "../contracts.js";

interface NodeProcessSpawnerOptions {
  /** Replaces Node's spawn, so adapter tests are deterministic. */
  spawnChild?: typeof spawn;
  /**
   * Runs every child at the lowest priority, for background work that must
   * give way to everything else. What cannot be lowered stays normal, and
   * `onFailure` hears why.
   *
   * `yieldsDrive` also makes children read only while nothing else wants the
   * drive, where Linux and the drive's scheduler support it. Beside a program
   * that never stops reading they hardly get on, so nobody may be waiting.
   */
  lowPriority?: { onFailure: (error: unknown) => void; yieldsDrive?: boolean };
  /**
   * Has the system write no core file when a child crashes, where Linux allows
   * it, for a caller waiting to start another: a crashed FFmpeg took 32 s to
   * exit while its core was written. `onFailure` hears why it cannot.
   */
  skipsCoreFile?: { onFailure: (error: unknown) => void };
}

/**
 * Starts a program that reads its drives only while nothing else wants them.
 * Set before the program begins, since a later change would miss its threads.
 */
const IDLE_DISK = ["ionice", "-c", "3"] as const;

/**
 * Starts a program that leaves no core file. The limit is one byte and not none:
 * Linux ignores a limit of none when it hands cores to a program, as systemd
 * has it do, but takes one as "do not" either way. Only the soft limit moves,
 * which needs no right a container may lack.
 */
const NO_CORE_FILE = ["prlimit", "--core=1:"] as const;

/**
 * Finds the command to put before a child's own, which is none where the system
 * has no such thing. Trying it once finds a system without the command, or one
 * that refuses it, before any child depends on it. Should it work now and fail
 * later, that child fails with its exit code; no known system does that.
 */
function findPrefix(
  prefix: typeof IDLE_DISK | typeof NO_CORE_FILE,
  onFailure: (error: unknown) => void,
): readonly string[] {
  if (process.platform !== "linux") return [];
  const [command, ...args] = prefix;
  const { error, status, stderr } = spawnSync(command, [...args, "true"], {
    encoding: "utf8",
  });
  if (status === 0) return prefix;
  onFailure(
    error ??
      new Error(`${command} exited with code ${status}: ${stderr.trim()}`),
  );
  return [];
}

/** Adapts Node child-process events to the process port. */
export class NodeProcessSpawner implements ProcessSpawner {
  /** Goes before every child's own command; empty unless an option needs it. */
  readonly #prefix: readonly string[];

  /** Spawns at normal priority with Node's own spawn unless told otherwise. */
  constructor(private readonly options: NodeProcessSpawnerOptions = {}) {
    const { lowPriority, skipsCoreFile } = options;
    this.#prefix = [
      ...(lowPriority?.yieldsDrive
        ? findPrefix(IDLE_DISK, lowPriority.onFailure)
        : []),
      ...(skipsCoreFile
        ? findPrefix(NO_CORE_FILE, skipsCoreFile.onFailure)
        : []),
    ];
  }

  /** Spawns without a shell and treats stdio closure as verified completion. */
  spawn(request: ProcessSpawnRequest): SpawnedProcess {
    const { spawnChild = spawn, lowPriority } = this.options;
    const [command = request.command, ...args] = [
      ...this.#prefix,
      request.command,
      ...request.args,
    ];
    const child = spawnChild(command, args, {
      shell: false,
      stdio: [request.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    if (child.stdout === null || child.stderr === null) {
      throw new Error("Spawned process did not expose piped output streams");
    }

    // A child may end before it has read everything; its exit says how it went.
    child.stdin?.on("error", () => {});
    child.stdin?.end(request.input);

    // A child that never started has no pid, and no pid means this process.
    if (lowPriority !== undefined && child.pid !== undefined) {
      try {
        setPriority(child.pid, constants.priority.PRIORITY_LOW);
      } catch (error) {
        lowPriority.onFailure(error);
      }
    }

    const exited = new Promise<ProcessExit>((resolve, reject) => {
      let settled = false;
      let spawned = false;
      child.once("spawn", () => {
        spawned = true;
      });
      child.on("error", (error) => {
        // After spawn, errors (e.g. failed kill delivery) do not mean closure.
        if (spawned || settled) return;
        settled = true;
        reject(error);
      });
      child.once("close", (code, signal) => {
        if (settled) return;
        settled = true;
        resolve({ code, signal });
      });
    });

    return {
      stdout: child.stdout,
      stderr: child.stderr,
      exited,
      terminate: (signal) => child.kill(signal),
    };
  }
}
