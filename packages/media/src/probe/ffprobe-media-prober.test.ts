import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MediaProbeOptions, MediaProbeResult } from "./contracts.js";
import { buildFfprobeArguments } from "./ffprobe/ffprobe-arguments.js";
import {
  FfprobeMediaProber,
  type FfprobeMediaProberOptions,
} from "./ffprobe-media-prober.js";
import { MediaProbeError } from "./media-probe-error.js";
import { FakeProcess, FakeProcessSpawner } from "../testing/fake-process.js";
import { idetReport } from "../testing/idet-report.js";

const MEDIA_PATH = "/media/Show S01E01.mkv";
const VALID_OUTPUT = JSON.stringify({
  streams: [{ codec_type: "video" }, { codec_type: "audio" }],
  format: { duration: "1320.042000" },
});
// A picture whose header does not say whether it is interlaced.
const SILENT_HEADER_OUTPUT = JSON.stringify({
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
  format: { duration: "1320.042000" },
});
const FILE_STATS = { size: 734_003_200, mtimeMs: 1_704_067_200_123.75 };
const TIMEOUT_MS = 30_000;
const GRACE_MS = 5_000;
const ONE_MIB = 1024 * 1024;

let spawner: FakeProcessSpawner;
let child: FakeProcess;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  spawner = new FakeProcessSpawner();
  child = new FakeProcess();
  spawner.enqueue(child);
});

afterEach(() => {
  vi.useRealTimers();
});

// Builds a prober wired to the fake spawner with spec-default limits.
function createProber(overrides: Partial<FfprobeMediaProberOptions> = {}) {
  return new FfprobeMediaProber({
    ffprobePath: "/opt/ffmpeg/ffprobe",
    ffmpegPath: "/opt/ffmpeg/ffmpeg",
    timeoutMs: TIMEOUT_MS,
    spawner,
    stat: () => Promise.resolve(FILE_STATS),
    ...overrides,
  });
}

// Tracks settlement so tests can assert a probe is still waiting on its child.
function track<T>(promise: Promise<T>) {
  const state = { settled: false };
  promise.then(
    () => (state.settled = true),
    () => (state.settled = true),
  );
  return state;
}

// Lets stream events and promise continuations run without advancing time. A
// probe reads the file's state before it spawns, so its child runs only after this.
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}

// Awaits a probe expected to fail and returns its typed error.
async function probeError(promise: Promise<unknown>): Promise<MediaProbeError> {
  const error = await promise.then(
    () => {
      throw new Error("Expected the probe to fail");
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(MediaProbeError);
  return error as MediaProbeError;
}

describe("FfprobeMediaProber", () => {
  describe("successful probes", () => {
    it("runs the configured executable with structured arguments", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      child.exit({ code: 0, signal: null });
      await probe.catch(() => undefined);

      expect(spawner.spawnCalls).toEqual([
        {
          command: "/opt/ffmpeg/ffprobe",
          args: buildFfprobeArguments(MEDIA_PATH),
        },
      ]);
    });

    it("returns normalized metadata assembled from chunked stdout", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      child.stdout.write(VALID_OUTPUT.slice(0, 10));
      child.stdout.write(VALID_OUTPUT.slice(10));
      child.exit({ code: 0, signal: null });

      await expect(probe).resolves.toEqual({
        durationMs: 1_320_042,
        hasAudio: true,
        hasVideo: true,
        video: null,
        audio: null,
        subtitleTracks: [],
        chapters: [],
        fileSize: 734_003_200,
        fileModifiedAt: 1_704_067_200_123,
      });
    });

    it("reads the file's size and modified time before ffprobe starts", async () => {
      const spawnsAtStat: [string, number][] = [];
      const probe = createProber({
        stat: (path) => {
          spawnsAtStat.push([path, spawner.spawnCalls.length]);
          return Promise.resolve(FILE_STATS);
        },
      }).probe(MEDIA_PATH);
      await flush();
      child.stdout.write(VALID_OUTPUT);
      child.exit({ code: 0, signal: null });
      await probe;

      expect(spawnsAtStat).toEqual([[MEDIA_PATH, 0]]);
    });

    it("still probes a file whose size and modified time cannot be read", async () => {
      const probe = createProber({
        stat: () => Promise.reject(new Error("EACCES")),
      }).probe(MEDIA_PATH);
      await flush();
      child.stdout.write(VALID_OUTPUT);
      child.exit({ code: 0, signal: null });

      await expect(probe).resolves.toMatchObject({
        durationMs: 1_320_042,
        fileSize: null,
        fileModifiedAt: null,
      });
    });

    it("clears its timers and ignores cancellation once settled", async () => {
      const controller = new AbortController();
      const probe = createProber().probe(MEDIA_PATH, {
        signal: controller.signal,
      });
      await flush();
      child.stdout.write(VALID_OUTPUT);
      child.exit({ code: 0, signal: null });
      await probe;

      controller.abort();
      expect(vi.getTimerCount()).toBe(0);
      expect(child.terminationSignals).toEqual([]);
    });
  });

  describe("process failures", () => {
    it("reports a synchronous spawn failure", async () => {
      const failing = {
        spawn: () => {
          throw new Error("spawn EACCES");
        },
      };
      const error = await probeError(
        createProber({ spawner: failing }).probe(MEDIA_PATH),
      );

      expect(error.code).toBe("spawn_failed");
      expect(error.message).toContain("spawn EACCES");
    });

    it("reports an asynchronous spawn failure such as a missing executable", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      child.fail(
        Object.assign(new Error("spawn ffprobe ENOENT"), { code: "ENOENT" }),
      );

      const error = await probeError(probe);
      expect(error.code).toBe("spawn_failed");
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([126, 127])(
      "reports code %i, of an ffprobe that never got going, as a spawn failure",
      async (code) => {
        const probe = createProber().probe(MEDIA_PATH);
        await flush();
        child.stderr.write("error while loading shared libraries\n");
        child.exit({ code, signal: null });

        const error = await probeError(probe);
        expect(error.code).toBe("spawn_failed");
        expect(error.message).toBe(
          `ffprobe could not be started: ffprobe exited with code ${code}: error while loading shared libraries`,
        );
      },
    );

    it("reports a non-zero exit with the last stderr line", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      child.stderr.write("[matroska] EBML header parsing failed\n");
      child.stderr.write(
        `${MEDIA_PATH}: Invalid data found when processing input\n`,
      );
      child.exit({ code: 1, signal: null });

      const error = await probeError(probe);
      expect(error.code).toBe("exited_with_error");
      expect(error.message).toBe(
        `ffprobe exited with code 1: ${MEDIA_PATH}: Invalid data found when processing input`,
      );
    });

    it("reports an unrequested signal exit", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      child.exit({ code: null, signal: "SIGSEGV" });

      const error = await probeError(probe);
      expect(error.code).toBe("terminated_by_signal");
      expect(error.message).toBe("ffprobe was terminated by SIGSEGV");
    });

    it("keeps error messages concise however much stderr is produced", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      child.stderr.write("early diagnostic\n");
      child.stderr.write(`${"x".repeat(200 * 1024)}\n`);
      child.stderr.write("\u001b[31m\u0000control\u0007 characters\n");
      child.exit({ code: 1, signal: null });

      const error = await probeError(probe);
      expect(error.message).toBe(
        "ffprobe exited with code 1: control characters",
      );
    });

    it("truncates a single oversized stderr line", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      child.stderr.write("y".repeat(100 * 1024));
      child.exit({ code: 1, signal: null });

      const error = await probeError(probe);
      expect(error.message.length).toBeLessThanOrEqual(300);
      expect(error.message.endsWith("…")).toBe(true);
    });

    it("reports malformed JSON from a successful exit", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      child.stdout.write("Duration: 00:22:00");
      child.exit({ code: 0, signal: null });

      expect((await probeError(probe)).code).toBe("invalid_json");
    });

    it("reports unusable metadata from a successful exit", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      child.stdout.write(JSON.stringify({ format: {} }));
      child.exit({ code: 0, signal: null });

      expect((await probeError(probe)).code).toBe("invalid_metadata");
    });
  });

  describe("bounded execution", () => {
    it("terminates a child whose stdout exceeds 1 MiB and waits for closure", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      const state = track(probe);
      child.stdout.write(Buffer.alloc(ONE_MIB, 0x20));
      await flush();
      expect(child.terminationSignals).toEqual([]);

      child.stdout.write("x");
      await flush();
      expect(child.terminationSignals).toEqual(["SIGTERM"]);
      expect(state.settled).toBe(false);

      child.exit({ code: null, signal: "SIGTERM" });
      const error = await probeError(probe);
      expect(error.code).toBe("output_limit_exceeded");
    });

    it("times out at the configured deadline and waits for closure", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      const state = track(probe);

      await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
      expect(child.terminationSignals).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      expect(child.terminationSignals).toEqual(["SIGTERM"]);
      expect(state.settled).toBe(false);

      child.exit({ code: null, signal: "SIGTERM" });
      const error = await probeError(probe);
      expect(error.code).toBe("timed_out");
      expect(error.message).toBe(`ffprobe timed out after ${TIMEOUT_MS} ms`);
    });

    it("does not force termination when the child closes within the grace period", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
      child.exit({ code: null, signal: "SIGTERM" });
      await probe.catch(() => undefined);

      await vi.advanceTimersByTimeAsync(GRACE_MS * 2);
      expect(child.terminationSignals).toEqual(["SIGTERM"]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("forces termination after five seconds and still waits for closure", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      const state = track(probe);
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

      await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
      expect(child.terminationSignals).toEqual(["SIGTERM"]);

      await vi.advanceTimersByTimeAsync(1);
      expect(child.terminationSignals).toEqual(["SIGTERM", "SIGKILL"]);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(state.settled).toBe(false);

      child.exit({ code: null, signal: "SIGKILL" });
      expect((await probeError(probe)).code).toBe("timed_out");
    });

    it("tolerates a termination request that throws", async () => {
      child.terminate = () => {
        throw new Error("kill EPERM");
      };
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS + GRACE_MS);

      child.exit({ code: null, signal: "SIGKILL" });
      expect((await probeError(probe)).code).toBe("timed_out");
    });
  });

  describe("reading the file's state", () => {
    let answers: (() => void)[] = [];
    const hangingStat = {
      stat: () =>
        new Promise<typeof FILE_STATS>((resolve) =>
          answers.push(() => resolve(FILE_STATS)),
        ),
    };

    // Unanswered reads keep their places in the limit every probe shares.
    afterEach(() => {
      for (const answer of answers) answer();
      answers = [];
    });

    it("times out when the file system never answers", async () => {
      const probe = createProber(hangingStat).probe(MEDIA_PATH);
      const error = probeError(probe);
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

      expect((await error).code).toBe("timed_out");
      expect(spawner.spawnCalls).toEqual([]);
    });

    it("cancels while the file system has not answered", async () => {
      const controller = new AbortController();
      const probe = createProber(hangingStat).probe(MEDIA_PATH, {
        signal: controller.signal,
      });
      controller.abort();

      expect((await probeError(probe)).code).toBe("cancelled");
      expect(spawner.spawnCalls).toEqual([]);
    });

    it("probes without the state while dead drives hold every place", async () => {
      const controller = new AbortController();
      const dead = [1, 2, 3].map(() =>
        probeError(
          createProber(hangingStat).probe("/dead/a.mkv", {
            signal: controller.signal,
          }),
        ),
      );
      const probe = createProber().probe(MEDIA_PATH);
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS / 3);
      expect(spawner.spawnCalls).toHaveLength(1);
      child.stdout.write(VALID_OUTPUT);
      child.exit({ code: 0, signal: null });

      await expect(probe).resolves.toMatchObject({
        durationMs: 1_320_042,
        fileSize: null,
        fileModifiedAt: null,
      });
      controller.abort();
      await Promise.all(dead);
    });
  });

  describe("cancellation", () => {
    it("does not spawn when already cancelled", async () => {
      const controller = new AbortController();
      controller.abort();

      const error = await probeError(
        createProber().probe(MEDIA_PATH, { signal: controller.signal }),
      );
      expect(error.code).toBe("cancelled");
      expect(spawner.spawnCalls).toEqual([]);
    });

    it("does not spawn when cancelled while the file's state is read", async () => {
      const controller = new AbortController();
      const probe = createProber({
        stat: () => {
          controller.abort();
          return Promise.resolve(FILE_STATS);
        },
      }).probe(MEDIA_PATH, { signal: controller.signal });

      expect((await probeError(probe)).code).toBe("cancelled");
      expect(spawner.spawnCalls).toEqual([]);
    });

    it("terminates an active child and settles only after closure", async () => {
      const controller = new AbortController();
      const probe = createProber().probe(MEDIA_PATH, {
        signal: controller.signal,
      });
      await flush();
      const state = track(probe);

      controller.abort();
      await flush();
      expect(child.terminationSignals).toEqual(["SIGTERM"]);
      expect(state.settled).toBe(false);

      child.exit({ code: null, signal: "SIGTERM" });
      expect((await probeError(probe)).code).toBe("cancelled");
    });

    it("keeps the first stop reason and terminates once per stage", async () => {
      const controller = new AbortController();
      const probe = createProber().probe(MEDIA_PATH, {
        signal: controller.signal,
      });
      await flush();

      controller.abort();
      controller.abort();
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
      child.stdout.write(Buffer.alloc(ONE_MIB + 1));
      await flush();
      expect(child.terminationSignals).toEqual(["SIGTERM", "SIGKILL"]);

      child.exit({ code: null, signal: "SIGKILL" });
      expect((await probeError(probe)).code).toBe("cancelled");
    });
  });

  describe("interlace detection", () => {
    const STORED = { fileSize: 734_003_200, fileModifiedAt: 1_704_067_200_123 };
    const UNRECORDED = { fileSize: null, fileModifiedAt: null };
    let decode: FakeProcess;

    beforeEach(() => {
      decode = new FakeProcess();
      spawner.enqueue(decode);
    });

    // Starts a probe and lets ffprobe report a silent header. The probe comes
    // back wrapped, so awaiting this does not wait for the decode too.
    async function reportSilentHeader(options?: MediaProbeOptions) {
      const probe = createProber().probe(MEDIA_PATH, options);
      await flush();
      child.stdout.write(SILENT_HEADER_OUTPUT);
      child.exit({ code: 0, signal: null });
      await flush();
      return { probe };
    }

    // The decode of this many seconds from a tenth of the way in.
    const decodeOf = (seconds: string) => ({
      command: "/opt/ffmpeg/ffmpeg",
      args: [
        ...["-nostdin", "-v", "info", "-ss", "132.004", "-t", seconds],
        ...["-i", MEDIA_PATH, "-map", "0:V:0", "-vf", "idet"],
        ...["-f", "null", "-"],
      ],
    });

    // Lets the short sample end without settling the picture, by default as an
    // unclear one, so the long one starts.
    async function reportUnsettledSample(
      counts: Parameters<typeof idetReport> = [0, 0, 5, 95],
    ) {
      const longDecode = new FakeProcess();
      spawner.enqueue(longDecode);
      const { probe } = await reportSilentHeader();
      decode.stderr.write(idetReport(...counts));
      decode.exit({ code: 0, signal: null });
      await flush();
      return { probe, longDecode };
    }

    it("decodes only 5 seconds when no frame of a progressive picture looks interlaced", async () => {
      const { probe } = await reportSilentHeader();
      decode.stderr.write(idetReport(0, 0, 90, 5));
      decode.exit({ code: 0, signal: null });

      await expect(probe).resolves.toMatchObject({
        video: { fieldOrder: "progressive", fieldOrderSource: "detected" },
        ...STORED,
      });
      expect(spawner.spawnCalls.slice(1)).toEqual([decodeOf("5")]);
      expect(vi.getTimerCount()).toBe(0);
    });

    // Counts measured on real files whose 5 seconds misled.
    it.each<
      [
        string,
        Parameters<typeof idetReport>,
        Parameters<typeof idetReport>,
        string,
      ]
    >([
      [
        "false hits in a progressive file",
        [91, 0, 8, 21],
        [91, 0, 608, 21],
        "progressive",
      ],
      [
        "a mostly progressive start to an interlaced file",
        [14, 0, 73, 63],
        [755, 0, 82, 63],
        "interlaced",
      ],
    ])(
      "lets 30 seconds overrule %s",
      async (_, shortCounts, longCounts, fieldOrder) => {
        const { probe, longDecode } = await reportUnsettledSample(shortCounts);
        longDecode.stderr.write(idetReport(...longCounts));
        longDecode.exit({ code: 0, signal: null });

        await expect(probe).resolves.toMatchObject({
          video: { fieldOrder, fieldOrderSource: "detected" },
          ...STORED,
        });
      },
    );

    it.each<
      [string, Parameters<typeof idetReport>, string | null, string | null]
    >([
      ["interlaced", [90, 0, 5, 5], "interlaced", "detected"],
      ["progressive", [5, 0, 90, 5], "progressive", "detected"],
      ["unclear", [0, 0, 5, 95], null, null],
    ])(
      "decodes 30 seconds after an unclear 5, and records an %s picture",
      async (_, counts, fieldOrder, fieldOrderSource) => {
        const { probe, longDecode } = await reportUnsettledSample();
        expect(spawner.spawnCalls.slice(1)).toEqual([
          decodeOf("5"),
          decodeOf("30"),
        ]);
        longDecode.stderr.write(idetReport(...counts));
        longDecode.exit({ code: 0, signal: null });

        await expect(probe).resolves.toMatchObject({
          video: { fieldOrder, fieldOrderSource },
          ...STORED,
        });
        expect(vi.getTimerCount()).toBe(0);
      },
    );

    it("forgets the file's state when the 30-second decode fails", async () => {
      const { probe, longDecode } = await reportUnsettledSample();
      longDecode.exit({ code: 1, signal: null });

      await expect(probe).resolves.toMatchObject({
        video: { fieldOrder: null, fieldOrderSource: null },
        ...UNRECORDED,
      });
    });

    it.each<[string, () => void]>([
      ["exits with an error", () => decode.exit({ code: 1, signal: null })],
      ["is killed", () => decode.exit({ code: null, signal: "SIGKILL" })],
      ["cannot start", () => decode.fail(new Error("spawn ffmpeg ENOENT"))],
    ])(
      "keeps the probe but forgets the file's state when the decode %s",
      async (_, end) => {
        const { probe } = await reportSilentHeader();
        decode.stderr.write(idetReport(90, 0, 0, 0));
        end();

        await expect(probe).resolves.toMatchObject({
          durationMs: 1_320_042,
          video: { codec: "mpeg4", fieldOrder: null, fieldOrderSource: null },
          ...UNRECORDED,
        });
      },
    );

    it("gives the decode only what is left of the timeout, then keeps the probe", async () => {
      const probe = createProber().probe(MEDIA_PATH);
      const state = track(probe);
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1_000);
      child.stdout.write(SILENT_HEADER_OUTPUT);
      child.exit({ code: 0, signal: null });
      await vi.advanceTimersByTimeAsync(999);
      expect(spawner.spawnCalls).toHaveLength(2);
      expect(decode.terminationSignals).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      expect(decode.terminationSignals).toEqual(["SIGTERM"]);
      expect(state.settled).toBe(false);

      // FFmpeg prints the counts so far as it stops; they cover a partial sample.
      decode.stderr.write(idetReport(90, 0, 0, 0));
      decode.exit({ code: 0, signal: null });
      await expect(probe).resolves.toMatchObject({
        video: { fieldOrder: null, fieldOrderSource: null },
        ...UNRECORDED,
      });
    });

    it("stops the decode when cancelled and settles only after closure", async () => {
      const controller = new AbortController();
      const { probe } = await reportSilentHeader({ signal: controller.signal });
      const state = track(probe);

      controller.abort();
      await flush();
      expect(decode.terminationSignals).toEqual(["SIGTERM"]);
      expect(state.settled).toBe(false);

      decode.exit({ code: null, signal: "SIGTERM" });
      expect((await probeError(probe)).code).toBe("cancelled");
    });

    it.each([
      ["interlaced", "detected"],
      ["progressive", "detected"],
      [null, null],
    ] as const)(
      "reuses a stored %s detection of an unchanged file without a decode",
      async (fieldOrder, fieldOrderSource) => {
        const { probe } = await reportSilentHeader({
          storedDetection: { ...STORED, fieldOrder },
        });

        await expect(probe).resolves.toMatchObject({
          video: { fieldOrder, fieldOrderSource },
          ...STORED,
        });
        expect(spawner.spawnCalls).toHaveLength(1);
      },
    );

    it.each([
      ["size", { ...STORED, fileSize: 1 }],
      ["modified time", { ...STORED, fileModifiedAt: 1 }],
    ])("decodes again when the file's %s changed", async (_, stamp) => {
      const { probe } = await reportSilentHeader({
        storedDetection: { ...stamp, fieldOrder: "interlaced" },
      });
      decode.stderr.write(idetReport(0, 0, 90, 0));
      decode.exit({ code: 0, signal: null });

      await expect(probe).resolves.toMatchObject({
        video: { fieldOrder: "progressive", fieldOrderSource: "detected" },
        ...STORED,
      });
    });

    it.each([
      ["a header that says", "field_order", "progressive"],
      ["no readable video block", "pix_fmt", undefined],
    ])("runs no decode for %s", async (_, field, value) => {
      const output = JSON.parse(SILENT_HEADER_OUTPUT) as {
        streams: Record<string, unknown>[];
      };
      output.streams[0][field] = value;
      const probe = createProber().probe(MEDIA_PATH);
      await flush();
      child.stdout.write(JSON.stringify(output));
      child.exit({ code: 0, signal: null });

      await expect(probe).resolves.toMatchObject({ hasVideo: true, ...STORED });
      expect(spawner.spawnCalls).toHaveLength(1);
    });
  });

  describe("a saved result", () => {
    const SAVED: MediaProbeResult = {
      durationMs: 9_000,
      hasAudio: true,
      hasVideo: false,
      video: null,
      audio: null,
      subtitleTracks: [],
      chapters: [],
      fileSize: 734_003_200,
      fileModifiedAt: 1_704_067_200_123,
    };

    it("is returned without starting ffprobe while the file is unchanged", async () => {
      await expect(
        createProber().probe(MEDIA_PATH, { savedResult: SAVED }),
      ).resolves.toBe(SAVED);
      expect(spawner.spawnCalls).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each<[string, Partial<MediaProbeResult>, boolean]>([
      ["the size changed", { fileSize: 1 }, true],
      ["the modified time changed", { fileModifiedAt: 1 }, true],
      [
        "neither state is known",
        { fileSize: null, fileModifiedAt: null },
        false,
      ],
    ])("is ignored when %s", async (_, stamp, readable) => {
      const probe = createProber(
        readable ? {} : { stat: () => Promise.reject(new Error("EIO")) },
      ).probe(MEDIA_PATH, { savedResult: { ...SAVED, ...stamp } });
      await flush();
      child.stdout.write(VALID_OUTPUT);
      child.exit({ code: 0, signal: null });

      await expect(probe).resolves.toMatchObject({ durationMs: 1_320_042 });
    });
  });

  describe("configuration", () => {
    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
      "rejects timeoutMs %s",
      (timeoutMs) => {
        expect(() => createProber({ timeoutMs })).toThrow(RangeError);
      },
    );

    it.each(["ffprobePath", "ffmpegPath"])("rejects an empty %s", (path) => {
      expect(() => createProber({ [path]: "" })).toThrow(RangeError);
    });
  });
});
