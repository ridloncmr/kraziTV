import { afterEach, describe, expect, it, vi } from "vitest";

import { FakePictureSpawner } from "../testing/fake-picture-spawner.js";
import { FakeProcess, FakeProcessSpawner } from "../testing/fake-process.js";
import { soundReport } from "../testing/sound-report.js";
import type { BreakDetectionFacts } from "./contracts.js";
import { detectBreaks } from "./detect-breaks.js";

const MEDIA_PATH = "/media/Show S01E01.mkv";
const EPISODE: BreakDetectionFacts = {
  durationMs: 1_320_000,
  hasAudio: true,
  isMovie: false,
};

// Checks a film with known black and silence, in seconds.
const check = async (
  black: [number, number][],
  silence: [number, number][],
  facts = EPISODE,
) => {
  const spawner = new FakePictureSpawner(
    black,
    soundReport(silence, silence, "-23.4"),
  );
  const detection = await detectBreaks(
    MEDIA_PATH,
    facts,
    { ffmpegPath: "ffmpeg", spawner },
    new AbortController(),
  );
  return { detection, decodes: spawner.decodes };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("detectBreaks", () => {
  it("returns a file's evidence in file order, its loudness, and the time taken", async () => {
    vi.spyOn(performance, "now")
      .mockReturnValueOnce(1_000)
      .mockReturnValueOnce(4_250.4);

    const { detection } = await check(
      [
        [299, 299.5],
        [600, 601],
      ],
      [
        [300, 300.5],
        [600, 602],
        [900, 901],
      ],
    );

    expect(detection).toEqual({
      candidates: [
        // Black that ends before its silence leaves two moments, not a pause.
        { instantMs: 299_250, blackMs: 500, silenceMs: null },
        { instantMs: 300_250, blackMs: 0, silenceMs: 500 },
        { instantMs: 600_500, blackMs: 1_000, silenceMs: 2_000 },
        { instantMs: 900_500, blackMs: 0, silenceMs: 1_000 },
      ],
      loudnessLufs: -23.4,
      tookMs: 3_250,
    });
  });

  it("returns silences whose picture was never decoded", async () => {
    // Twelve silences 20 s apart, deepest first, so the last two rank below the
    // ten a show checks.
    const silence = Array.from({ length: 12 }, (_, index): [number, number] => [
      200 + index * 20,
      202 + index * 19.9,
    ]);
    const { detection, decodes } = await check(
      [
        [200, 202],
        [220, 222],
      ],
      silence,
    );

    expect(decodes).toHaveLength(10);
    expect(detection?.candidates).toHaveLength(12);
    expect(
      detection?.candidates.filter(({ blackMs }) => blackMs === 0),
    ).toHaveLength(10);
  });

  it("keeps every silence under one black stretch", async () => {
    const { detection } = await check(
      [[300, 310]],
      [
        [300, 301],
        [303, 306],
      ],
    );

    expect(detection?.candidates).toEqual([
      { instantMs: 300_500, blackMs: 0, silenceMs: 1_000 },
      { instantMs: 304_500, blackMs: 7_500, silenceMs: 3_000 },
    ]);
  });

  it("adds silences to what the keyframes show when no silence is black", async () => {
    const { detection, decodes } = await check([[600, 610]], [[300, 301]]);

    expect(decodes).toEqual([[298.5, 302.5], null]);
    expect(detection?.candidates).toEqual([
      { instantMs: 300_500, blackMs: 0, silenceMs: 1_000 },
      { instantMs: 600_000, blackMs: 10_000, silenceMs: null },
    ]);
  });

  it("checks only the keyframes of a file with no sound", async () => {
    const { detection, decodes } = await check([[600, 610]], [], {
      ...EPISODE,
      hasAudio: false,
    });

    expect(decodes).toEqual([null]);
    expect(detection).toMatchObject({
      candidates: [{ instantMs: 600_000, blackMs: 10_000, silenceMs: null }],
      loudnessLufs: null,
    });
  });

  it("gives no answer and never decodes the picture once stopped", async () => {
    const spawner = new FakeProcessSpawner();
    const child = new FakeProcess();
    spawner.enqueue(child);
    const stop = new AbortController();
    const detection = detectBreaks(
      MEDIA_PATH,
      EPISODE,
      { ffmpegPath: "ffmpeg", spawner },
      stop,
    );
    stop.abort("cancelled");
    child.exit({ code: 255, signal: null });

    await expect(detection).resolves.toBeUndefined();
    expect(child.terminationSignals).toEqual(["SIGTERM"]);
    expect(spawner.spawnCalls).toHaveLength(1);
  });
});
