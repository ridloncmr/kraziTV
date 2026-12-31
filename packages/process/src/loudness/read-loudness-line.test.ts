import { describe, expect, it } from "vitest";

import { readLoudnessLine } from "./read-loudness-line.js";

describe("readLoudnessLine", () => {
  it.each([
    ["a measured loudness", "    I:         -23.4 LUFS", -23.4],
    ["sound too quiet to measure", "    I:         -70.0 LUFS", null],
    ["another figure of the report", "    Threshold: -35.7 LUFS", undefined],
    ["a file's own tag", "    I               : -10.0 LUFS", undefined],
    ["an empty line", "", undefined],
  ])("reads %s", (_label, line, loudness) => {
    expect(readLoudnessLine(line)).toBe(loudness);
  });
});
