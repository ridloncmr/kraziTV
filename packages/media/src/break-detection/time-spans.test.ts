import { describe, expect, it } from "vitest";

import { mergeSpans, overlapMs } from "./time-spans.js";

describe("overlapMs", () => {
  it.each([
    { name: "partly", b: [150, 300], shared: 50 },
    { name: "wholly", b: [120, 130], shared: 10 },
    { name: "by touching", b: [200, 300], shared: 0 },
    { name: "not at all", b: [500, 600], shared: 0 },
  ])("measures stretches that meet $name", ({ b, shared }) => {
    const [startMs = 0, endMs = 0] = b;
    expect(overlapMs({ startMs: 100, endMs: 200 }, { startMs, endMs })).toBe(
      shared,
    );
  });
});

describe("mergeSpans", () => {
  it("joins stretches that overlap, nest, or touch, whatever their order", () => {
    const spans = [
      { startMs: 900, endMs: 950 },
      { startMs: 150, endMs: 300 },
      { startMs: 100, endMs: 200 },
      { startMs: 160, endMs: 170 },
      { startMs: 300, endMs: 400 },
    ];

    expect(mergeSpans(spans)).toEqual([
      { startMs: 100, endMs: 400 },
      { startMs: 900, endMs: 950 },
    ]);
    expect(spans[2]).toEqual({ startMs: 100, endMs: 200 });
  });
});
