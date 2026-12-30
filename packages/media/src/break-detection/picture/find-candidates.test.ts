import { describe, expect, it } from "vitest";

import {
  blackReport,
  FakePictureSpawner,
} from "../../testing/fake-picture-spawner.js";
import { FakeProcess, FakeProcessSpawner } from "../../testing/fake-process.js";
import { BreakDetectionError } from "../break-detection-error.js";
import type { BreakDetectionFacts, Silence } from "../contracts.js";
import { findCandidates } from "./find-candidates.js";

const MEDIA_PATH = "/media/Show S01E01.mkv";
const EPISODE: BreakDetectionFacts = {
  durationMs: 1_320_000,
  hasAudio: true,
  isMovie: false,
};
const MOVIE = { ...EPISODE, durationMs: 5_400_000, isMovie: true };

// Half-second silences at the given seconds, already ranked.
const silencesAt = (...seconds: number[]): Silence[] =>
  seconds.map((at) => ({
    startMs: at * 1_000,
    endMs: at * 1_000 + 500,
    deepMs: 500,
  }));

// Twelve silences 20 s apart, from 200 s.
const TWELVE = silencesAt(
  ...Array.from({ length: 12 }, (_, index) => 200 + index * 20),
);

// Checks a film with known black stretches, in seconds.
const check = async (
  black: [number, number][],
  silences: Silence[],
  facts = EPISODE,
) => {
  const spawner = new FakePictureSpawner(black);
  const candidates = await findCandidates(
    MEDIA_PATH,
    facts,
    silences,
    { ffmpegPath: "ffmpeg", spawner },
    new AbortController(),
  );
  return { candidates, decodes: spawner.decodes };
};

describe("findCandidates", () => {
  it("decodes a small picture around a silence, then only keyframes", async () => {
    const spawner = new FakeProcessSpawner();
    const children = [new FakeProcess(), new FakeProcess()];
    children.forEach((child) => spawner.enqueue(child));
    const found = findCandidates(
      MEDIA_PATH,
      EPISODE,
      silencesAt(300),
      { ffmpegPath: "/opt/ffmpeg/ffmpeg", spawner },
      new AbortController(),
    );
    for (const [index, child] of children.entries()) {
      await expect.poll(() => spawner.spawnCalls.length).toBe(index + 1);
      child.stderr.write("Input #0\n");
      child.exit({ code: 0, signal: null });
    }
    await expect(found).resolves.toEqual([]);

    const shared = ["-nostdin", "-nostats", "-v", "info"];
    const fileTimes = ["-copyts", "-start_at_zero"];
    const picture = ["-i", MEDIA_PATH, "-map", "0:V:0", "-vf"];
    const filters = (black: string) =>
      `scale=320:-2,tpad=stop=1:color=white,blackdetect=${black}:pic_th=0.98:pix_th=0.05`;
    expect(spawner.spawnCalls).toEqual([
      {
        command: "/opt/ffmpeg/ffmpeg",
        args: [
          ...[...shared, ...fileTimes, "-ss", "298.500", "-t", "3.500"],
          ...[...picture, filters("d=0.1"), "-f", "null", "-"],
        ],
      },
      {
        command: "/opt/ffmpeg/ffmpeg",
        args: [
          ...[...shared, ...fileTimes, "-skip_frame", "nokey"],
          ...[...picture, filters("d=0.5"), "-f", "null", "-"],
        ],
      },
    ]);
  });

  it("returns black with silence, and black alone, in file order", async () => {
    const { candidates } = await check(
      [
        [299, 299.5],
        [600.1, 601],
      ],
      silencesAt(600, 300),
    );

    expect(candidates).toEqual([
      { instantMs: 299_250, blackMs: 500, silenceMs: null },
      { instantMs: 600_300, blackMs: 900, silenceMs: 500 },
    ]);
  });

  it("stops at a show's 10 deepest silences when two were black", async () => {
    const { candidates, decodes } = await check(
      [
        [200, 201],
        [380, 381],
        [420, 421],
      ],
      TWELVE,
    );

    expect(decodes).toHaveLength(10);
    expect(candidates?.map(({ instantMs }) => instantMs)).toEqual([
      200_250, 380_250,
    ]);
  });

  it("checks the rest of a show when only one of the 10 was black", async () => {
    const { candidates, decodes } = await check(
      [
        [200, 201],
        // Black near a silence, but not during it, does not count.
        [221, 221.4],
        [420, 421],
      ],
      TWELVE,
    );

    expect(decodes).toHaveLength(12);
    expect(candidates?.map(({ instantMs }) => instantMs)).toEqual([
      200_250, 221_200, 420_250,
    ]);
  });

  it("counts black once when both rounds see part of it", async () => {
    const { candidates } = await check(
      [[201, 204]],
      [...TWELVE.slice(0, 10), ...silencesAt(203)],
    );

    expect(candidates).toEqual([
      { instantMs: 203_250, blackMs: 3_000, silenceMs: 500 },
    ]);
  });

  it("checks all of a movie's silences, whatever is black", async () => {
    const silences = TWELVE.map(({ startMs, endMs, deepMs }) => ({
      startMs: startMs + 1_000_000,
      endMs: endMs + 1_000_000,
      deepMs,
    }));
    const { candidates, decodes } = await check(
      [
        [1_200, 1_201],
        [1_220, 1_221],
        [1_420, 1_421],
      ],
      silences,
      MOVIE,
    );

    expect(decodes).toHaveLength(12);
    expect(candidates).toHaveLength(3);
  });

  it.each([
    { name: "no silences", silences: [], decodes: [null] },
    {
      name: "no black near its silence",
      silences: silencesAt(300),
      decodes: [[298.5, 302], null],
    },
  ])("checks the keyframes of a file with $name", async (file) => {
    const { candidates, decodes } = await check([[600, 610]], file.silences);

    expect(decodes).toEqual(file.decodes);
    // Only the first black keyframe is surely dark.
    expect(candidates).toEqual([
      { instantMs: 600_000, blackMs: 10_000, silenceMs: null },
    ]);
  });

  it("drops black inside the ignored start and end", async () => {
    const { candidates } = await check(
      [
        [0, 2],
        [600, 601],
        [1_318, 1_320],
      ],
      [],
    );

    expect(candidates).toEqual([
      { instantMs: 600_000, blackMs: 1_000, silenceMs: null },
    ]);
  });

  it("loses none of 2,000 black moments", async () => {
    const black = Array.from(
      { length: 2_000 },
      (_, index): [number, number] => [1_000 + index * 2, 1_001 + index * 2],
    );
    // More than the runner's retained stderr, so the tail cannot hold it.
    expect(blackReport(black).length).toBeGreaterThan(128 * 1024);

    const { candidates } = await check(black, [], {
      ...MOVIE,
      durationMs: 7_200_000,
    });
    expect(candidates).toHaveLength(2_000);
  });

  it("gives no answer and starts no further decode once stopped", async () => {
    const spawner = new FakeProcessSpawner();
    const child = new FakeProcess();
    spawner.enqueue(child);
    const stop = new AbortController();
    const found = findCandidates(
      MEDIA_PATH,
      EPISODE,
      silencesAt(300, 600),
      { ffmpegPath: "ffmpeg", spawner },
      stop,
    );
    stop.abort("cancelled");
    expect(child.terminationSignals).toEqual(["SIGTERM"]);
    child.stderr.write(blackReport([[300, 301]]));
    child.exit({ code: 0, signal: null });

    await expect(found).resolves.toBeUndefined();
    expect(spawner.spawnCalls).toHaveLength(1);
  });

  it("rejects when one decode fails, rather than return part of the evidence", async () => {
    const spawner = new FakeProcessSpawner();
    const child = new FakeProcess();
    spawner.enqueue(child);
    const found = findCandidates(
      MEDIA_PATH,
      EPISODE,
      silencesAt(300, 600),
      { ffmpegPath: "ffmpeg", spawner },
      new AbortController(),
    );
    child.stderr.write("Invalid data found\n");
    child.exit({ code: 183, signal: null });

    await expect(found).rejects.toEqual(
      new BreakDetectionError(
        "FFmpeg exited with code 183: Invalid data found",
      ),
    );
    // The decode, and the question whether FFmpeg itself works.
    expect(spawner.spawnCalls).toHaveLength(2);
  });
});
