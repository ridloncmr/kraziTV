import { describe, expect, it } from "vitest";

import { pairBlackWithSilence } from "./pair-black-with-silence.js";

const black = { startMs: 300_000, endMs: 302_000 };

describe("pairBlackWithSilence", () => {
  it.each([
    {
      name: "a silence that starts later",
      silence: { startMs: 301_000, endMs: 304_000, deepMs: 0 },
      instantMs: 301_500,
    },
    {
      name: "a silence inside the black",
      silence: { startMs: 300_200, endMs: 300_600, deepMs: 0 },
      instantMs: 300_400,
    },
    {
      name: "a silence around the black",
      silence: { startMs: 290_000, endMs: 303_000, deepMs: 0 },
      instantMs: 301_000,
    },
  ])(
    "puts the instant in the middle of what $name shares",
    ({ silence, instantMs }) => {
      expect(pairBlackWithSilence([black], [silence])).toEqual([
        {
          instantMs,
          blackMs: 2_000,
          silenceMs: silence.endMs - silence.startMs,
        },
      ]);
    },
  );

  it("pairs black with the silence that shares the most of it", () => {
    const brief = { startMs: 300_000, endMs: 300_400, deepMs: 400 };
    const longer = { startMs: 301_000, endMs: 302_000, deepMs: 0 };

    expect(pairBlackWithSilence([black], [brief, longer])).toEqual([
      { instantMs: 301_500, blackMs: 2_000, silenceMs: 1_000 },
    ]);
  });

  it("keeps black alone, in its own middle", () => {
    const touching = { startMs: 302_000, endMs: 303_000, deepMs: 0 };

    expect(pairBlackWithSilence([black], [touching])).toEqual([
      { instantMs: 301_000, blackMs: 2_000, silenceMs: null },
    ]);
  });
});
