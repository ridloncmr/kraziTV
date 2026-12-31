import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeProcess, FakeProcessSpawner } from "../../testing/fake-process.js";
import { generatedClip } from "../../testing/generated-clip.js";
import type { GeneratedClip } from "../contracts.js";
import { ClipRenderer } from "./clip-renderer.js";

const CLEAN_EXIT = { code: 0, signal: null };
const FAILED_EXIT = { code: 1, signal: null };

let folder: string;
let file: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  folder = await mkdtemp(join(tmpdir(), "krazitv-clip-"));
  file = join(folder, "clip.mp4");
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(folder, { recursive: true });
});

/** A renderer over FFmpeg processes the test drives, and the version it then asks for. */
const setup = (renders = 1) => {
  const spawner = new FakeProcessSpawner();
  const versionSpawner = new FakeProcessSpawner();
  const processes = Array.from({ length: renders }, () => new FakeProcess());
  processes.forEach((process) => spawner.enqueue(process));
  const version = new FakeProcess();
  versionSpawner.enqueue(version);
  const renderer = new ClipRenderer({
    ffmpegPath: "ffmpeg",
    spawner,
    versionSpawner,
  });
  const ask = (overrides: Partial<GeneratedClip> = {}, target = file) => {
    const cancel = new AbortController();
    const render = renderer.render(
      generatedClip(overrides),
      target,
      cancel.signal,
    );
    // Read later by most tests; an early rejection must not end the run.
    render.catch(() => {});
    return { cancel, render };
  };
  return { spawner, versionSpawner, processes, version, ask };
};

const started = (spawner: FakeProcessSpawner, count = 1) =>
  vi.waitFor(() => expect(spawner.spawnCalls).toHaveLength(count));

/** Writes what FFmpeg would have so far, where it was told to. */
const writeOutput = (spawner: FakeProcessSpawner, content = "clip") =>
  writeFile(spawner.spawnCalls.at(-1)?.args.at(-1) ?? "", content);

describe("ClipRenderer", () => {
  it("names the file only once FFmpeg has finished it", async () => {
    const { spawner, processes, ask } = setup();
    const { render } = ask();
    await started(spawner);
    await writeOutput(spawner);

    expect(await readdir(folder)).toEqual(["clip.mp4.partial"]);
    processes[0]?.exit(CLEAN_EXIT);
    await render;

    expect(await readdir(folder)).toEqual(["clip.mp4"]);
  });

  it("holds an FFmpeg that fails and works otherwise against the clip", async () => {
    const { spawner, processes, version, versionSpawner, ask } = setup();
    const { render } = ask({
      background: { kind: "loop", file: "/media/it's [bad].mkv" },
    });
    await started(spawner);
    await writeOutput(spawner);
    processes[0]?.writeStderr("/media/it's [bad].mkv: Invalid data found\n");
    processes[0]?.exit(FAILED_EXIT);
    await started(versionSpawner);
    version.writeStdout("ffmpeg version 7.1\n");
    version.exit(CLEAN_EXIT);

    await expect(render).rejects.toMatchObject({
      name: "ClipRenderError",
      isClipAtFault: true,
      message: "FFmpeg exited with code 1: [redacted]: Invalid data found",
    });
    expect(await readdir(folder)).toEqual([]);
  });

  it("keeps the output path out of its message", async () => {
    const { spawner, processes, version, versionSpawner, ask } = setup();
    const { render } = ask();
    await started(spawner);
    processes[0]?.writeStderr(`${file}.partial: No space left on device\n`);
    processes[0]?.exit(FAILED_EXIT);
    await started(versionSpawner);
    version.writeStdout("ffmpeg version 7.1\n");
    version.exit(CLEAN_EXIT);

    await expect(render).rejects.toThrow(
      /: \[redacted\]: No space left on device$/,
    );
  });

  it.each([
    ["crashes", { code: null, signal: "SIGSEGV" as const }],
    ["is killed for memory", { code: null, signal: "SIGKILL" as const }],
    ["never got going", { code: 127, signal: null }],
  ])("blames FFmpeg and not the clip when it %s", async (_label, exit) => {
    const { spawner, processes, versionSpawner, ask } = setup();
    const { render } = ask();
    await started(spawner);
    await writeOutput(spawner);
    processes[0]?.exit(exit);

    await expect(render).rejects.toMatchObject({ isClipAtFault: false });
    expect(versionSpawner.spawnCalls).toEqual([]);
    expect(await readdir(folder)).toEqual([]);
  });

  it("blames FFmpeg when it cannot be started", async () => {
    const { spawner, processes, ask } = setup();
    const { render } = ask();
    await started(spawner);
    processes[0]?.fail(new Error("spawn ffmpeg ENOENT"));

    await expect(render).rejects.toMatchObject({
      isClipAtFault: false,
      message: "FFmpeg could not be started: spawn ffmpeg ENOENT",
    });
  });

  it("blames an FFmpeg that cannot even give its version", async () => {
    const { spawner, processes, version, versionSpawner, ask } = setup();
    const { render } = ask();
    await started(spawner);
    processes[0]?.exit(FAILED_EXIT);
    await started(versionSpawner);
    version.exit(FAILED_EXIT);

    await expect(render).rejects.toMatchObject({ isClipAtFault: false });
  });

  it("stops FFmpeg when cancelled, leaving no part of the clip and any older one alone", async () => {
    const { spawner, processes, ask } = setup();
    await writeFile(file, "older");
    const { cancel, render } = ask();
    await started(spawner);
    await writeOutput(spawner);
    cancel.abort(new Error("shutting down"));

    expect(processes[0]?.terminationSignals).toEqual(["SIGTERM"]);
    // FFmpeg asked to stop finishes its file and may exit cleanly.
    processes[0]?.exit(CLEAN_EXIT);
    await expect(render).rejects.toThrow("shutting down");
    expect(await readdir(folder)).toEqual(["clip.mp4"]);
    expect(await readFile(file, "utf8")).toBe("older");
  });

  it("starts nothing for a render already cancelled", async () => {
    const { spawner, ask } = setup();
    const { cancel, render } = ask();
    cancel.abort(new Error("changed their mind"));

    await expect(render).rejects.toThrow("changed their mind");
    expect(spawner.spawnCalls).toEqual([]);
  });

  it("stops an FFmpeg that takes far too long, and does not blame the clip", async () => {
    const { spawner, processes, ask } = setup();
    const { render } = ask();
    await started(spawner);
    await writeOutput(spawner);
    vi.advanceTimersByTime(10 * 60_000);
    processes[0]?.exit({ code: null, signal: "SIGTERM" });

    await expect(render).rejects.toMatchObject({
      isClipAtFault: false,
      message: "FFmpeg was stopped: timed_out",
    });
    expect(await readdir(folder)).toEqual([]);
  });

  it("makes one clip at a time, and goes on after one that failed", async () => {
    const { spawner, processes, ask } = setup(2);
    const first = ask();
    const second = ask({}, join(folder, "second.mp4"));
    await started(spawner);
    await new Promise((resolve) => setImmediate(resolve));
    expect(spawner.spawnCalls).toHaveLength(1);

    processes[0]?.exit({ code: null, signal: "SIGSEGV" });
    await expect(first.render).rejects.toThrow("SIGSEGV");
    await started(spawner, 2);
    await writeOutput(spawner);
    processes[1]?.exit(CLEAN_EXIT);
    await second.render;

    expect(await readdir(folder)).toEqual(["second.mp4"]);
  });
});
