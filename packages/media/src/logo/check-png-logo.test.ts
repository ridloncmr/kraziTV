import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { FakeProcess, FakeProcessSpawner } from "../testing/fake-process.js";
import {
  compressedZeros,
  pngChunk,
  pngWithChunks,
} from "../testing/png-chunks.js";
import { checkPngLogo } from "./check-png-logo.js";

const STILL = {
  codec_name: "png",
  width: 640,
  height: 320,
  nb_read_frames: "1",
};
// What ffprobe 6.1 logs for a picture past the pixel limit.
const TOO_MANY_PIXELS =
  "[png @ 0x57be] [IMGUTILS @ 0x7ffc] Picture size 6000x6000 exceeds specified max pixel count 16777216, see the documentation if you wish to increase it\n";

let directory: string;
let path: string;
let spawner: FakeProcessSpawner;
let child: FakeProcess;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "krazitv-png-logo-"));
  path = join(directory, "upload.png");
});

afterAll(() => rm(directory, { recursive: true, force: true }));

beforeEach(async () => {
  await writeFile(path, pngWithChunks());
  spawner = new FakeProcessSpawner();
  child = new FakeProcess();
  spawner.enqueue(child);
});

afterEach(() => {
  vi.useRealTimers();
});

// Starts a check against the arranged child.
function check(): Promise<void> {
  return checkPngLogo(path, {
    ffprobePath: "/opt/ffprobe",
    timeoutMs: 1_000,
    spawner,
  });
}

// Ends the child cleanly after it reported these streams.
function report(streams: object[], stderr = ""): void {
  child.stderr.write(stderr);
  child.stdout.write(JSON.stringify({ streams }));
  child.exit({ code: 0, signal: null });
}

describe("checkPngLogo", () => {
  it("accepts one still picture up to 4096 pixels on a side", async () => {
    const checked = check();
    report([{ ...STILL, width: 4096, height: 4096 }]);

    await expect(checked).resolves.toBeUndefined();
  });

  it("lets ffprobe open the file only as a PNG, and never an address", async () => {
    const checked = check();
    report([STILL]);
    await checked;

    const [request] = spawner.spawnCalls;
    expect(request?.command).toBe("/opt/ffprobe");
    expect(request?.args.join(" ")).toContain(
      "-format_whitelist png_pipe,apng -protocol_whitelist file",
    );
    expect(request?.args.slice(-2)).toEqual(["-i", path]);
  });

  it("limits the memory ffprobe may take for one allocation", async () => {
    const checked = check();
    report([STILL]);
    await checked;

    expect(spawner.spawnCalls[0]?.args.join(" ")).toContain(
      "-max_alloc 268435456",
    );
  });

  it.each([
    ["text", "zTXt", "note\0\0"],
    ["international text", "iTXt", "note\0\x01\0en\0note\0"],
    ["a color profile", "iCCP", "profile\0\0"],
  ])(
    "refuses %s that expands past 8 MiB, and keeps a little of it",
    async (_name, type, start) => {
      const chunk = (data: Buffer) =>
        pngChunk(type, Buffer.concat([Buffer.from(start, "latin1"), data]));
      const half = chunk(await compressedZeros(5));
      for (const [chunks, refused] of [
        [[chunk(deflateSync("made by hand"))], false],
        [[half], false],
        [[half, half], true],
        [[chunk(await compressedZeros(9))], true],
        [[chunk(Buffer.from("not compressed"))], true],
      ] as const) {
        await writeFile(path, pngWithChunks(...chunks));
        child = new FakeProcess();
        spawner = new FakeProcessSpawner();
        spawner.enqueue(child);
        const checked = check();
        report([STILL]);

        if (refused) {
          await expect(checked).rejects.toMatchObject({
            name: "LogoRefusedError",
            code: "oversized_data",
          });
        } else {
          await expect(checked).resolves.toBeUndefined();
        }
      }
    },
  );

  it.each([
    ["one pixel too wide", [{ ...STILL, width: 4097 }], "", "too_large"],
    ["one pixel too tall", [{ ...STILL, height: 4097 }], "", "too_large"],
    [
      "past the pixel limit",
      [{ codec_name: "png", width: 0, height: 0 }],
      TOO_MANY_PIXELS,
      "too_large",
    ],
    ["animated", [{ ...STILL, codec_name: "apng" }], "", "animated"],
    ["two pictures", [{ ...STILL, nb_read_frames: "2" }], "", "animated"],
    [
      "cut short",
      [{ codec_name: "png", width: 0, height: 0 }],
      "[png @ 0x5c9e] chunk too big\n",
      "not_png",
    ],
    ["another format", [{ ...STILL, codec_name: "mjpeg" }], "", "not_png"],
    ["empty", [], "", "not_png"],
  ])("refuses a file that is %s", async (_name, streams, stderr, code) => {
    const checked = check();
    report(streams, stderr);

    await expect(checked).rejects.toMatchObject({
      name: "LogoRefusedError",
      code,
    });
  });

  it("refuses a file ffprobe will not open", async () => {
    const checked = check();
    child.exit({ code: 1, signal: null });

    await expect(checked).rejects.toMatchObject({ code: "not_png" });
  });

  it("reports an ffprobe that cannot start as a probe failure, not a bad file", async () => {
    const checked = check();
    child.fail(new Error("spawn ENOENT"));

    await expect(checked).rejects.toMatchObject({
      name: "MediaProbeError",
      code: "spawn_failed",
    });
  });

  it("stops an ffprobe that takes too long and waits for it to close", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const checked = check();
    const failure = expect(checked).rejects.toMatchObject({
      name: "MediaProbeError",
      code: "timed_out",
    });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(child.terminationSignals).toEqual(["SIGTERM"]);
    child.exit({ code: null, signal: "SIGTERM" });
    await failure;
  });
});
