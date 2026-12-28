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
  nb_read_frames: "1",
};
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

// Starts a check and waits until it has started ffprobe.
async function checkUntilSpawned(): Promise<{ checked: Promise<void> }> {
  const checked = check();
  await vi.waitFor(() => expect(spawner.spawnCalls).toHaveLength(1));
  return { checked };
}

// Checks these bytes, which must be refused before ffprobe starts.
async function expectRefusedUnopened(png: Buffer, code: string): Promise<void> {
  await writeFile(path, png);
  await expect(check()).rejects.toMatchObject({
    name: "LogoRefusedError",
    code,
  });
  expect(spawner.spawnCalls).toEqual([]);
}

// Ends the child cleanly after it reported these streams.
function report(streams: object[]): void {
  child.stdout.write(JSON.stringify({ streams }));
  child.exit({ code: 0, signal: null });
}

// Writes the header chunk of a gray PNG of this size.
function headerOf(width: number, height: number): Buffer {
  const content = Buffer.alloc(13);
  content.writeUInt32BE(width);
  content.writeUInt32BE(height, 4);
  content[8] = 8;
  return pngChunk("IHDR", content);
}

describe("checkPngLogo", () => {
  it("accepts one still picture", async () => {
    const { checked } = await checkUntilSpawned();
    report([STILL]);

    await expect(checked).resolves.toBeUndefined();
  });

  it("lets ffprobe open the file only as a PNG, and never an address", async () => {
    const { checked } = await checkUntilSpawned();
    report([STILL]);
    await checked;

    const [request] = spawner.spawnCalls;
    expect(request?.command).toBe("/opt/ffprobe");
    expect(request?.args.join(" ")).toContain(
      "-format_whitelist png_pipe -protocol_whitelist file",
    );
    expect(request?.args.slice(-2)).toEqual(["-i", path]);
  });

  it("limits the memory ffprobe may take for one allocation", async () => {
    const { checked } = await checkUntilSpawned();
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
    "refuses %s that expands past 8 MiB unopened, and keeps a little of it",
    async (_name, type, start) => {
      const chunk = (data: Buffer) =>
        pngChunk(type, Buffer.concat([Buffer.from(start, "latin1"), data]));
      const half = chunk(await compressedZeros(5));
      for (const chunks of [
        [half, half],
        [chunk(await compressedZeros(9))],
        [chunk(Buffer.from("not compressed"))],
      ]) {
        await expectRefusedUnopened(pngWithChunks(...chunks), "oversized_data");
      }

      const little = chunk(deflateSync("made by hand"));
      await writeFile(path, pngWithChunks(half, little));
      const { checked } = await checkUntilSpawned();
      report([STILL]);
      await expect(checked).resolves.toBeUndefined();
    },
  );

  it("refuses hundreds of extra chunks unopened, however small", async () => {
    const notes = Array.from({ length: 300 }, (_, index) =>
      pngChunk("tEXt", Buffer.from(`note${index}\0`)),
    );
    await expectRefusedUnopened(pngWithChunks(...notes), "oversized_data");
  });

  it("keeps a picture split into many chunks", async () => {
    const pieces = Array.from({ length: 300 }, () =>
      pngChunk("IDAT", Buffer.alloc(0)),
    );
    await writeFile(path, pngWithChunks(...pieces));
    const { checked } = await checkUntilSpawned();
    report([STILL]);
    await expect(checked).resolves.toBeUndefined();
  });

  it("refuses picture data far past the picture's last row, unopened", async () => {
    const bomb = Buffer.concat([
      signature,
      header,
      pngChunk("IDAT", await compressedZeros(1)),
      end,
    ]);
    await expectRefusedUnopened(bomb, "oversized_data");
  });

  const whole = pngWithChunks();
  const signature = whole.subarray(0, 8);
  const header = whole.subarray(8, 33);
  const end = pngChunk("IEND", Buffer.alloc(0));
  // Its length points far past the end of the file.
  const overlong = Buffer.from("7fffffff74455874", "hex");
  it.each([
    ["empty", Buffer.alloc(0), "not_png"],
    ["not a PNG", Buffer.from("#EXTM3U\nhttp://127.0.0.1/a.ts\n"), "not_png"],
    ["cut short", whole.subarray(0, -1), "not_png"],
    ["missing its end", whole.subarray(0, -end.length), "not_png"],
    [
      "one pixel too wide",
      Buffer.concat([signature, headerOf(4097, 1), end]),
      "too_large",
    ],
    [
      "one pixel too tall",
      Buffer.concat([signature, headerOf(1, 4097), end]),
      "too_large",
    ],
    [
      "holding a damaged picture",
      Buffer.concat([signature, header, pngChunk("IDAT", signature), end]),
      "not_png",
    ],
    ["missing its header", Buffer.concat([signature, end]), "not_png"],
    ["given a second header", pngWithChunks(header), "not_png"],
    [
      "given a header of the wrong size",
      Buffer.concat([signature, pngChunk("IHDR", Buffer.alloc(14)), end]),
      "not_png",
    ],
    [
      "given an end that holds something",
      Buffer.concat([whole.subarray(0, -12), pngChunk("IEND", signature)]),
      "not_png",
    ],
    [
      "damaged",
      Buffer.from(whole).fill(0xff, whole.length - 20, whole.length - 18),
      "not_png",
    ],
    [
      "hiding a picture behind a broken length",
      Buffer.concat([signature, header, overlong, whole]),
      "not_png",
    ],
    [
      "hiding a picture behind a broken picture",
      Buffer.concat([signature, header, end, whole]),
      "oversized_data",
    ],
    [
      "followed by anything",
      Buffer.concat([whole, Buffer.from([0])]),
      "oversized_data",
    ],
    ["animated", pngWithChunks(pngChunk("acTL", Buffer.alloc(8))), "animated"],
  ])("refuses a file that is %s unopened", async (_name, png, code) => {
    await expectRefusedUnopened(png, code);
  });

  it.each([
    ["two pictures", [{ ...STILL, nb_read_frames: "2" }]],
    ["a picture it cannot decode", [{ codec_name: "png" }]],
    ["another format", [{ ...STILL, codec_name: "mjpeg" }]],
    ["nothing", []],
  ])("refuses a file ffprobe reports as %s", async (_name, streams) => {
    const { checked } = await checkUntilSpawned();
    report(streams);

    await expect(checked).rejects.toMatchObject({
      name: "LogoRefusedError",
      code: "not_png",
    });
  });

  it("refuses a file ffprobe will not open", async () => {
    const { checked } = await checkUntilSpawned();
    child.exit({ code: 1, signal: null });

    await expect(checked).rejects.toMatchObject({ code: "not_png" });
  });

  it("reports an ffprobe that cannot start as a probe failure, not a bad file", async () => {
    const { checked } = await checkUntilSpawned();
    child.fail(new Error("spawn ENOENT"));

    await expect(checked).rejects.toMatchObject({
      name: "MediaProbeError",
      code: "spawn_failed",
    });
  });

  it("stops an ffprobe that takes too long and waits for it to close", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { checked } = await checkUntilSpawned();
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
