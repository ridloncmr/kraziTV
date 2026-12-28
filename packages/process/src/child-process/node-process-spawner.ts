import { spawn } from "node:child_process";
import { constants, setPriority } from "node:os";

import type {
  ProcessExit,
  ProcessSpawner,
  ProcessSpawnRequest,
  SpawnedProcess,
} from "./contracts.js";

interface NodeProcessSpawnerOptions {
  /** Replaces Node's spawn, so adapter tests are deterministic. */
  spawnChild?: typeof spawn;
  /**
   * Runs every child at the lowest priority, for background work that must
   * give way to everything else. A child whose priority cannot be set runs at
   * the normal one, and `onFailure` hears why.
   */
  lowPriority?: { onFailure: (error: unknown) => void };
}

/** Adapts Node child-process events to the process port. */
export class NodeProcessSpawner implements ProcessSpawner {
  /** Spawns at normal priority with Node's own spawn unless told otherwise. */
  constructor(private readonly options: NodeProcessSpawnerOptions = {}) {}

  /** Spawns without a shell and treats stdio closure as verified completion. */
  spawn(request: ProcessSpawnRequest): SpawnedProcess {
    const { spawnChild = spawn, lowPriority } = this.options;
    const child = spawnChild(request.command, [...request.args], {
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
