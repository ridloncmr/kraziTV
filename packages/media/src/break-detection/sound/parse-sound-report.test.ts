import { describe, expect, it } from "vitest";

import { soundReport } from "../../testing/sound-report.js";
import { parseSoundReport } from "./parse-sound-report.js";

const DURATION_MS = 1_320_000;

// Splits a canned report as the child runner does.
const parse = (report: string) =>
  parseSoundReport(report.split("\n"), DURATION_MS);

describe("parseSoundReport", () => {
  it("reads each silence in whole milliseconds, and the loudness", () => {
    const report = soundReport(
      [
        [302.12117, 303.4],
        [600, 600.5],
      ],
      [],
      "-23.4",
    );

    expect(parse(report)).toEqual({
      silences: [
        { startMs: 302_121, endMs: 303_400, deepMs: 0 },
        { startMs: 600_000, endMs: 600_500, deepMs: 0 },
      ],
      loudnessLufs: -23.4,
    });
  });

  it("adds up the deep stretches inside each silence", () => {
    const report = soundReport(
      [
        [300, 302],
        [400, 401],
      ],
      [
        // Rounding can put a deep stretch slightly outside its silence.
        [299.99, 300.5],
        [301, 301.25],
        [400.5, 401],
      ],
      "-20.0",
    );

    expect(parse(report).silences).toEqual([
      { startMs: 300_000, endMs: 302_000, deepMs: 750 },
      { startMs: 400_000, endMs: 401_000, deepMs: 500 },
    ]);
  });

  it("ends a silence the file cut off where the file ends", () => {
    const report = soundReport([[1_318, null]], [[1_319, null]], "-20.0");

    expect(parse(report).silences).toEqual([
      { startMs: 1_318_000, endMs: DURATION_MS, deepMs: 1_000 },
    ]);
  });

  it("does not stretch a silence cut off by a channel layout change", () => {
    const report =
      soundReport([[300, null]], [[300, null]], "-31.0") +
      soundReport([[900, 901]], [], "-19.5");

    expect(parse(report)).toEqual({
      silences: [
        { startMs: 300_000, endMs: 300_300, deepMs: 100 },
        { startMs: 900_000, endMs: 901_000, deepMs: 0 },
      ],
      loudnessLufs: null,
    });
  });

  it.each([
    { parts: ["-21.8", "-42.3"], loudnessLufs: null },
    { parts: ["-21.8", "-70.0"], loudnessLufs: -21.8 },
    { parts: ["-70.0", "-21.8"], loudnessLufs: -21.8 },
    { parts: ["-70.0", "nan"], loudnessLufs: null },
  ])(
    "gives $loudnessLufs for parts measured at $parts",
    ({ parts, loudnessLufs }) => {
      const report = parts.map((lufs) => soundReport([], [], lufs)).join("");

      expect(parse(report).loudnessLufs).toBe(loudnessLufs);
    },
  );

  it("reads a silence that starts just before zero or in exponent form", () => {
    const report = soundReport([[-0.021, 0.5]], [[2.08333e-5, 0.5]], "-20.0");

    expect(parse(report).silences).toEqual([
      { startMs: -21, endMs: 500, deepMs: 500 },
    ]);
  });

  it("finds nothing in a report from a file with no audio", () => {
    expect(parse("Stream mapping:\n")).toEqual({
      silences: [],
      loudnessLufs: null,
    });
  });

  it.each(["-70.0", "nan"])(
    "has no loudness when FFmpeg reports %s",
    (lufs) => {
      expect(parse(soundReport([], [], lufs)).loudnessLufs).toBeNull();
    },
  );

  it("ignores a file's own tags that look like results", () => {
    const report = [
      "    title           : [ametadata@quiet @ 0x1] lavfi.silence_start=5",
      "    I               : -10.0 LUFS",
    ].join("\n");

    expect(parse(report)).toEqual({ silences: [], loudnessLufs: null });
  });
});
