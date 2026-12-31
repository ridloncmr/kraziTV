import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeProcess, FakeProcessSpawner } from "../../testing/fake-process.js";
import { buildFfprobeArguments } from "./ffprobe-arguments.js";
import { readChapters } from "./read-chapters.js";

const PATH = "/media/Show S01E01.mkv";
// Its header does not say whether it is interlaced, which a probe would decode.
const OUTPUT = JSON.stringify({
  streams: [
    {
      codec_type: "video",
      codec_name: "mpeg4",
      pix_fmt: "yuv420p",
      width: 640,
      height: 480,
      field_order: "unknown",
    },
  ],
  chapters: [{ start_time: "600.000000", tags: { title: "Act Two" } }],
  format: { duration: "1320.000000" },
});

let spawner: FakeProcessSpawner;
let child: FakeProcess;
let stop: AbortController;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  spawner = new FakeProcessSpawner();
  child = new FakeProcess();
  spawner.enqueue(child);
  stop = new AbortController();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Reads the file's chapters through the fake ffprobe. */
function read() {
  return readChapters(
    PATH,
    { ffprobePath: "ffprobe", spawner, timeoutMs: 30_000 },
    stop.signal,
  );
}

describe("readChapters", () => {
  it("reads the marks with one ffprobe run and no decode", async () => {
    const reading = read();
    child.stdout.write(OUTPUT);
    child.exit({ code: 0, signal: null });

    await expect(reading).resolves.toEqual([
      { startMs: 600_000, title: "Act Two" },
    ]);
    expect(spawner.spawnCalls).toEqual([
      { command: "ffprobe", args: buildFfprobeArguments(PATH) },
    ]);
  });

  it.each([
    ["fails", { code: 1, signal: null }, "exited_with_error"],
    ["writes nothing", { code: 0, signal: null }, "invalid_json"],
  ])(
    "blames ffprobe when it %s and has no version, and else the file",
    async (_, exit, code) => {
      const failure = expect(read()).rejects.toMatchObject({ code });
      child.exit(exit);
      await failure;

      spawner.isProgramDamaged = true;
      child = new FakeProcess();
      spawner.enqueue(child);
      const broken = expect(read()).rejects.toMatchObject({
        code: "spawn_failed",
        // The log is where an owner finds out what is wrong with it.
        message: expect.stringMatching(
          /^ffprobe could not be started: it does not work at all: asked for its version, it gave none within 30 seconds \(.+\)$/,
        ),
      });
      child.exit(exit);
      await broken;
    },
  );

  it.each([
    ["timed_out", () => vi.advanceTimersByTimeAsync(30_000)],
    ["cancelled", async () => stop.abort()],
  ])("rejects as %s once ffprobe has closed", async (code, end) => {
    const failure = expect(read()).rejects.toMatchObject({ code });
    await end();
    child.exit({ code: null, signal: "SIGTERM" });
    await failure;
  });

  it("starts nothing when already cancelled", async () => {
    stop.abort();

    await expect(read()).rejects.toMatchObject({ code: "cancelled" });
    expect(spawner.spawnCalls).toEqual([]);
  });
});
