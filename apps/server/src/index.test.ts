import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
} from "./testing/test-environment.js";

const DEAD_DRIVE_LOG = "A drive stopped answering";
const READY = "Handles SIGTERM";
// The server logs that it listens just before it can handle a signal.
const ANNOUNCE_READY = `process.on("newListener", (event) => {
  if (event === "SIGTERM") console.log("${READY}");
});`;

let server: ChildProcess | undefined;

afterEach(async () => {
  if (server?.exitCode === null && server.signalCode === null) {
    server.kill("SIGKILL");
    await once(server, "exit");
  }
  server = undefined;
  await cleanUpTestEnvironment();
});

/** Finds a port for the server process, whose settings refuse port 0. */
async function findFreePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

/**
 * Starts the real entry point in its own process and resolves once it listens
 * and handles signals. `preload` is module source that runs in that process first.
 */
async function startServer(directory: string, preload: string) {
  const port = await findFreePort();
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      "--import",
      `data:text/javascript,${encodeURIComponent(preload + ANNOUNCE_READY)}`,
      fileURLToPath(new URL("index.ts", import.meta.url)),
    ],
    {
      // Away from the repository, so no developer's .env is read.
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        HOST: "127.0.0.1",
        PORT: String(port),
        KRAZITV_DATA_DIR: join(directory, "data"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  server = child;
  let output = "";
  await new Promise<void>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      if ([READY, "Server listening"].every((line) => output.includes(line)))
        resolve();
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", () => reject(new Error(`Never listened: ${output}`)));
  });
  return { child, port, output: () => output };
}

// Windows has neither these signals nor a FIFO to hold a read with.
describe.skipIf(process.platform === "win32")("stopping the server", () => {
  it("exits by itself when no read is stuck", async () => {
    const { child, output } = await startServer(
      await createTemporaryDirectory(),
      "",
    );

    child.kill("SIGTERM");

    await expect(once(child, "close")).resolves.toEqual([0, null]);
    expect(output()).not.toContain(DEAD_DRIVE_LOG);
  }, 30_000);

  it("lets work that outlasts the dead-drive limit finish first", async () => {
    const { child, port, output } = await startServer(
      await createTemporaryDirectory(),
      "",
    );
    const body = JSON.stringify({ displayName: "Owner", password: "password" });
    const slow = request({
      agent: false,
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/auth/setup",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        expect: "100-continue",
      },
    });
    const response = once(slow, "response") as Promise<[IncomingMessage]>;
    const closed = once(child, "close");
    slow.flushHeaders();
    // The server answers this once it has taken the request on.
    await once(slow, "continue");

    child.kill("SIGTERM");
    // Two seconds past the five a stopped server gives a dead drive.
    const [[answer]] = await Promise.all([
      response,
      delay(7_000).then(() => slow.end(body)),
    ]);
    answer.resume();
    expect(answer.statusCode).toBe(201);
    await expect(closed).resolves.toEqual([0, null]);
    expect(output()).not.toContain(DEAD_DRIVE_LOG);
  }, 30_000);

  it.each(["SIGTERM", "SIGINT"] as const)(
    "ends itself after %s when a drive never answers a read",
    async (signal) => {
      const directory = await createTemporaryDirectory();
      const fifo = join(directory, "dead-drive");
      execFileSync("mkfifo", [fifo]);
      // Opening a FIFO nobody writes to holds a file thread, as a read on a
      // dead network drive does.
      const { child, output } = await startServer(
        directory,
        `import { open } from "node:fs"; open(${JSON.stringify(fifo)}, "r", () => {});`,
      );

      child.kill(signal);

      await expect(once(child, "close")).resolves.toEqual([null, signal]);
      expect(output().split(DEAD_DRIVE_LOG)).toHaveLength(2);
    },
    30_000,
  );
});
