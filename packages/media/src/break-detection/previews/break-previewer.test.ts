import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeProcess, FakeProcessSpawner } from "../../testing/fake-process.js";
import { BreakPreviewer } from "./break-previewer.js";

const MEDIA_PATH = "/media/Show S01E01.mkv";
const CLEAN_EXIT = { code: 0, signal: null };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

/** Lets promise continuations and stream events run without advancing time. */
const flush = async () => {
  await new Promise((resolve) => setImmediate(resolve));
};

// A previewer over children the test drives, and one frame request per instant.
const setup = (children: number) => {
  const spawner = new FakeProcessSpawner();
  const processes = Array.from({ length: children }, () => new FakeProcess());
  processes.forEach((process) => spawner.enqueue(process));
  const previewer = new BreakPreviewer({ ffmpegPath: "ffmpeg", spawner });
  const ask = (atMs: number) => {
    const viewer = new AbortController();
    const preview = previewer.frame(MEDIA_PATH, atMs, viewer.signal);
    // Read later by most tests; an early rejection must not end the run.
    preview.catch(() => {});
    return { viewer, preview };
  };
  return { spawner, processes, previewer, ask };
};

describe("BreakPreviewer", () => {
  it("returns everything FFmpeg wrote, however far past the usual limit", async () => {
    const { processes, previewer } = setup(1);
    const clip = previewer.clip(
      MEDIA_PATH,
      { startMs: 0, endMs: 10_000 },
      new AbortController().signal,
    );
    const half = Buffer.alloc(1024 * 1024, 7);

    processes[0].stdout.write(half);
    processes[0].stdout.write(half);
    await flush();
    processes[0].exit(CLEAN_EXIT);

    expect((await clip)?.equals(Buffer.concat([half, half]))).toBe(true);
  });

  it("runs two at once and starts the next when one has closed", async () => {
    const { spawner, processes, ask } = setup(3);
    ask(1_000);
    ask(2_000);
    ask(3_000);
    await flush();
    expect(spawner.spawnCalls).toHaveLength(2);

    processes[0].exit(CLEAN_EXIT);
    await flush();

    expect(spawner.spawnCalls).toHaveLength(3);
    expect(spawner.spawnCalls[2].args).toContain("3.000");
  });

  it("stops the FFmpeg of a caller who left, and frees its place once it closes", async () => {
    const { spawner, processes, ask } = setup(3);
    const left = ask(1_000);
    ask(2_000);
    ask(3_000);
    await flush();

    left.viewer.abort();
    await flush();
    expect(processes[0].terminationSignals).toEqual(["SIGTERM"]);
    expect(processes[1].terminationSignals).toEqual([]);
    expect(spawner.spawnCalls).toHaveLength(2);

    processes[0].exit({ code: null, signal: "SIGTERM" });
    await expect(left.preview).resolves.toBeUndefined();
    await flush();
    expect(spawner.spawnCalls).toHaveLength(3);
  });

  it("starts nothing for a caller who left while waiting", async () => {
    const { spawner, processes, ask } = setup(2);
    ask(1_000);
    ask(2_000);
    const waiting = ask(3_000);

    waiting.viewer.abort();
    await expect(waiting.preview).resolves.toBeUndefined();
    processes[0].exit(CLEAN_EXIT);
    await flush();

    expect(spawner.spawnCalls).toHaveLength(2);
  });

  it("stops an FFmpeg that takes longer than a minute", async () => {
    const { processes, ask } = setup(1);
    const { preview } = ask(1_000);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(processes[0].terminationSignals).toEqual(["SIGTERM"]);
    processes[0].exit({ code: 255, signal: null });

    await expect(preview).rejects.toThrow("The preview was stopped: timed_out");
  });

  it("says why FFmpeg failed, and when there is no picture at the instant", async () => {
    const { processes, ask } = setup(2);
    const broken = ask(1_000);
    const pastTheEnd = ask(2_000);

    processes[0].stderr.write("moov atom not found\n");
    await flush();
    processes[0].exit({ code: 1, signal: null });
    processes[1].exit(CLEAN_EXIT);

    await expect(broken.preview).rejects.toThrow(
      "FFmpeg exited with code 1: moov atom not found",
    );
    await expect(pastTheEnd.preview).rejects.toThrow(
      "The file has no picture there",
    );
  });

  it("stops running and waiting previews at shutdown, and starts no more", async () => {
    const { spawner, processes, previewer, ask } = setup(3);
    const previews = [ask(1_000), ask(2_000), ask(3_000)];
    await flush();

    previewer.shutdown();
    previews.push(ask(4_000));
    for (const process of processes.slice(0, 2)) {
      expect(process.terminationSignals).toEqual(["SIGTERM"]);
      process.exit({ code: 255, signal: null });
    }

    for (const { preview } of previews) await expect(preview).rejects.toThrow();
    expect(spawner.spawnCalls).toHaveLength(2);
  });
});
