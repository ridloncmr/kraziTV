import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { constants, getPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { NodeProcessSpawner } from "./node-process-spawner.js";

const collect = (chunks: Buffer[]): string => Buffer.concat(chunks).toString();

// Builds a Node child stand-in whose lifecycle events the test emits by hand.
function fakeNodeChild() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("NodeProcessSpawner", () => {
  it("spawns a real executable and exposes both output streams", async () => {
    const child = new NodeProcessSpawner().spawn({
      command: process.execPath,
      args: [
        "-e",
        "process.stdout.write('json'); process.stderr.write('diag')",
      ],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));

    await expect(child.exited).resolves.toEqual({ code: 0, signal: null });
    expect(collect(stdout)).toBe("json");
    expect(collect(stderr)).toBe("diag");
  });

  it("never invokes a shell and passes argv unchanged", () => {
    const nodeChild = fakeNodeChild();
    const spawnChild = vi.fn(() => nodeChild);
    const spawner = new NodeProcessSpawner({
      spawnChild: spawnChild as unknown as typeof spawn,
    });

    spawner.spawn({ command: "/opt/ffprobe", args: ["-i", "a & b.mkv"] });

    expect(spawnChild).toHaveBeenCalledWith(
      "/opt/ffprobe",
      ["-i", "a & b.mkv"],
      expect.objectContaining({
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  });

  it("gives the child its input and then the end of it", async () => {
    const child = new NodeProcessSpawner().spawn({
      command: process.execPath,
      args: ["-e", "process.stdin.pipe(process.stdout)"],
      input: Buffer.from("picture"),
    });
    const stdout: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));

    await expect(child.exited).resolves.toEqual({ code: 0, signal: null });
    expect(collect(stdout)).toBe("picture");
  });

  it("reports the exit of a child that never reads its input", async () => {
    // Far more than a pipe holds, so writing the rest fails.
    const input = Buffer.alloc(4 * 1024 * 1024);
    const child = new NodeProcessSpawner().spawn({
      command: process.execPath,
      args: ["-e", "process.exit(3)"],
      input,
    });
    await expect(child.exited).resolves.toEqual({ code: 3, signal: null });

    const missing = new NodeProcessSpawner().spawn({
      command: `missing-krazitv-executable-${process.pid}`,
      args: [],
      input,
    });
    await expect(missing.exited).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects the exit promise when the executable cannot be spawned", async () => {
    const child = new NodeProcessSpawner().spawn({
      command: `missing-krazitv-executable-${process.pid}`,
      args: [],
    });

    await expect(child.exited).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not mistake a post-spawn process error for closure", async () => {
    const nodeChild = fakeNodeChild();
    const spawner = new NodeProcessSpawner({
      spawnChild: (() => nodeChild) as unknown as typeof spawn,
    });
    const child = spawner.spawn({ command: "ffprobe", args: [] });
    const settled = vi.fn();
    void child.exited.then(settled, settled);

    nodeChild.emit("spawn");
    nodeChild.emit("error", new Error("signal delivery failed"));
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    nodeChild.emit("close", null, "SIGKILL");
    await expect(child.exited).resolves.toEqual({
      code: null,
      signal: "SIGKILL",
    });
  });

  it("forwards termination signals to the child", () => {
    const nodeChild = fakeNodeChild();
    const spawner = new NodeProcessSpawner({
      spawnChild: (() => nodeChild) as unknown as typeof spawn,
    });

    spawner.spawn({ command: "ffprobe", args: [] }).terminate("SIGTERM");

    expect(nodeChild.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("runs a child at the lowest priority only when asked", async () => {
    const onFailure = vi.fn();
    const priorityOf = async (spawner: NodeProcessSpawner) => {
      const child = spawner.spawn({
        command: process.execPath,
        args: ["-p", "require('node:os').getPriority()"],
      });
      const stdout: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      await child.exited;
      return Number(collect(stdout));
    };

    await expect(
      priorityOf(new NodeProcessSpawner({ lowPriority: { onFailure } })),
    ).resolves.toBe(constants.priority.PRIORITY_LOW);
    await expect(priorityOf(new NodeProcessSpawner())).resolves.toBe(
      getPriority(),
    );
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("keeps the child and reports why when its priority cannot be set", () => {
    const onFailure = vi.fn();
    // Above every real pid, so the system knows no such process.
    const nodeChild = Object.assign(fakeNodeChild(), { pid: 2 ** 31 - 1 });
    const spawner = new NodeProcessSpawner({
      spawnChild: (() => nodeChild) as unknown as typeof spawn,
      lowPriority: { onFailure },
    });

    const child = spawner.spawn({ command: "ffmpeg", args: [] });

    expect(child.stdout).toBe(nodeChild.stdout);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "ERR_SYSTEM_ERROR" }),
    );
  });

  it("never lowers its own priority when a child does not start", async () => {
    const before = getPriority();
    const onFailure = vi.fn();
    const child = new NodeProcessSpawner({ lowPriority: { onFailure } }).spawn({
      command: `missing-krazitv-executable-${process.pid}`,
      args: [],
    });

    await expect(child.exited).rejects.toMatchObject({ code: "ENOENT" });
    expect(getPriority()).toBe(before);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it.runIf(process.platform === "linux")(
    "leaves the drive to everything else only when asked, on Linux",
    async () => {
      const onFailure = vi.fn();
      // Without arguments, ionice prints the class it runs in itself.
      const drivePriority = async (yieldsDrive: boolean) => {
        const child = new NodeProcessSpawner({
          lowPriority: { onFailure, yieldsDrive },
        }).spawn({ command: "ionice", args: [] });
        const stdout: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
        await child.exited;
        return collect(stdout).trim();
      };

      await expect(drivePriority(true)).resolves.toBe("idle");
      await expect(drivePriority(false)).resolves.not.toBe("idle");
      expect(onFailure).not.toHaveBeenCalled();
    },
  );

  it.runIf(process.platform === "linux")(
    "has a crashing child leave no core file only when asked, on Linux",
    async () => {
      const onFailure = vi.fn();
      const coreLimit = async (spawner: NodeProcessSpawner) => {
        const child = spawner.spawn({
          command: "prlimit",
          args: ["--core", "--output", "SOFT", "--noheadings", "--raw"],
        });
        const stdout: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
        await child.exited;
        return collect(stdout).trim();
      };

      // One byte is the limit under which Linux leaves none, however it stores them.
      await expect(
        coreLimit(new NodeProcessSpawner({ skipsCoreFile: { onFailure } })),
      ).resolves.toBe("1");
      await expect(
        coreLimit(
          new NodeProcessSpawner({
            lowPriority: { onFailure, yieldsDrive: true },
            skipsCoreFile: { onFailure },
          }),
        ),
      ).resolves.toBe("1");
      await expect(coreLimit(new NodeProcessSpawner())).resolves.not.toBe("1");
      expect(onFailure).not.toHaveBeenCalled();
    },
  );

  it.runIf(process.platform === "linux")(
    "still names the signal that ended a child it keeps from leaving a core file",
    async () => {
      const child = new NodeProcessSpawner({
        skipsCoreFile: { onFailure: vi.fn() },
      }).spawn({
        command: process.execPath,
        args: ["-e", "process.kill(process.pid, 'SIGSEGV')"],
      });

      await expect(child.exited).resolves.toEqual({
        code: null,
        signal: "SIGSEGV",
      });
    },
  );

  it.runIf(process.platform === "linux")(
    "still runs a child where ionice or prlimit is missing, and reports each once",
    async () => {
      vi.stubEnv("PATH", "/nonexistent");
      const onFailure = vi.fn();
      const onCoreFailure = vi.fn();
      const spawner = new NodeProcessSpawner({
        lowPriority: { onFailure, yieldsDrive: true },
        skipsCoreFile: { onFailure: onCoreFailure },
      });
      const run = () =>
        spawner.spawn({ command: process.execPath, args: ["-e", ""] }).exited;

      await expect(run()).resolves.toEqual({ code: 0, signal: null });
      await expect(run()).resolves.toEqual({ code: 0, signal: null });
      expect(onFailure).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: "ENOENT" }),
      );
      expect(onCoreFailure).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: "ENOENT" }),
      );
    },
  );

  it.runIf(process.platform === "linux")(
    "still runs a child where the system refuses ionice, and says why",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "krazitv-ionice-"));
      try {
        await writeFile(
          join(directory, "ionice"),
          "#!/bin/sh\necho 'not permitted' >&2\nexit 1\n",
          { mode: 0o755 },
        );
        vi.stubEnv("PATH", directory);
        const onFailure = vi.fn();
        const { exited } = new NodeProcessSpawner({
          lowPriority: { onFailure, yieldsDrive: true },
        }).spawn({ command: process.execPath, args: ["-e", ""] });

        await expect(exited).resolves.toEqual({ code: 0, signal: null });
        expect(onFailure).toHaveBeenCalledExactlyOnceWith(
          new Error("ionice exited with code 1: not permitted"),
        );
      } finally {
        await rm(directory, { recursive: true });
      }
    },
  );
});
