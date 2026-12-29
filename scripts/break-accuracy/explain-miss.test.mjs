import { describe, expect, it } from "vitest";

import { explainMiss, LEVEL_MS } from "./explain-miss.mjs";

const MARK_MS = 300_000;

/** What FFmpeg prints for one black stretch, in seconds. */
function black(start, end) {
  return `[blackdetect @ 0x55] black_start:${start} black_end:${end} black_duration:${end - start}`;
}

/** What FFmpeg prints for sound at one level from `start` to `end` seconds. */
function sound(start, end, db) {
  const lines = [];
  for (let ms = start * 1_000; ms < end * 1_000; ms += LEVEL_MS) {
    lines.push(
      `[Parsed_ametadata_3 @ 0x55] frame:1 pts:1 pts_time:${ms / 1_000}`,
      `[Parsed_ametadata_3 @ 0x55] lavfi.astats.Overall.Peak_level=${db}`,
    );
  }
  return lines.join("\n");
}

/** Explains one report, with nothing trusted in the file unless given. */
function reasonFor(lines, trustedMs = []) {
  return explainMiss(lines.join("\n"), MARK_MS, trustedMs).reason;
}

describe("explainMiss", () => {
  it("tells a fade with background noise from a silent one", () => {
    const fade = black(299, 301);

    expect(reasonFor([fade, sound(296, 304, "-30.5")])).toBe(
      "black, with sound",
    );
    expect(
      reasonFor([fade, sound(296, 300, "-12"), sound(300, 301, "-inf")]),
    ).toBe("black and silent");
  });

  it("ignores a silence that does not meet the black", () => {
    const report = [
      black(299, 299.5),
      sound(296, 301, "-20"),
      sound(301, 303, "-70"),
    ];

    expect(reasonFor(report)).toBe("black, with sound");
  });

  it("ignores a silence shorter than the detector's", () => {
    const report = [
      sound(296, 300, "-20"),
      sound(300, 300.25, "-70"),
      sound(300.25, 304, "-20"),
    ];

    expect(reasonFor(report)).toBe("neither");
  });

  it("says when only the sound pauses, and when black is too far away", () => {
    expect(reasonFor([black(303.5, 304), sound(296, 304, "-60")])).toBe(
      "silent, not black",
    );
  });

  it("says when another trusted point within a minute won", () => {
    const report = [black(299, 301), sound(296, 304, "-60")];

    expect(reasonFor(report, [MARK_MS + 40_000])).toBe(
      "gave way to another point",
    );
    expect(reasonFor(report, [MARK_MS + 90_000])).toBe("black and silent");
  });

  it("gives the level the sound stayed below", () => {
    const report = [
      black(299, 301),
      sound(296, 300, "-12"),
      sound(300, 301, "-41.2"),
      sound(301, 304, "-12"),
    ].join("\n");

    expect(explainMiss(report, MARK_MS, []).quietestDb).toBe(-41.2);
    expect(explainMiss(black(299, 301), MARK_MS, []).quietestDb).toBeNull();
  });
});
