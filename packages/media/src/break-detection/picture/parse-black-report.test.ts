import { describe, expect, it } from "vitest";

import { blackReport } from "../../testing/fake-picture-spawner.js";
import { isBlackReportLine, parseBlackReport } from "./parse-black-report.js";

describe("parseBlackReport", () => {
  it("reads each black stretch in whole milliseconds", () => {
    const report = blackReport([
      [20.0436, 22.045],
      [1_301, 1_302.12],
    ]);

    expect(parseBlackReport(report.split("\n"))).toEqual([
      { startMs: 20_044, endMs: 22_045 },
      { startMs: 1_301_000, endMs: 1_302_120 },
    ]);
  });

  it("finds nothing in the lines FFmpeg prints around a report", () => {
    const lines = [
      "Input #0, matroska,webm, from '/media/black_start:1 black_end:2.mkv':",
      "[out#0/null @ 0x5b66a5e07840] Output file is empty, nothing was encoded",
      "frame=  120 fps=0.0 q=-0.0 Lsize=N/A time=00:00:13.72 bitrate=N/A",
    ];

    expect(lines.some(isBlackReportLine)).toBe(false);
    expect(parseBlackReport(lines)).toEqual([]);
  });
});
