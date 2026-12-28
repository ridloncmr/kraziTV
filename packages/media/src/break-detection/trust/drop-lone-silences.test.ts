import { describe, expect, it } from "vitest";

import { dropLoneSilences } from "./drop-lone-silences.js";

const silenceAt = (instantMs: number) => ({
  instantMs,
  blackMs: 0,
  silenceMs: 800,
});

describe("dropLoneSilences", () => {
  it("keeps a silence only within 3 seconds of a chapter mark, on either side", () => {
    const chapters = [{ startMs: 600_000, title: null }];

    expect(
      dropLoneSilences(
        [596_999, 597_000, 603_000, 603_001].map(silenceAt),
        chapters,
      ),
    ).toEqual([597_000, 603_000].map(silenceAt));
  });

  it("keeps all black, with or without silence, far from any mark", () => {
    const black = [
      { instantMs: 400_000, blackMs: 100, silenceMs: null },
      { instantMs: 500_000, blackMs: 700, silenceMs: 900 },
    ];

    expect(dropLoneSilences([...black, silenceAt(700_000)], [])).toEqual(black);
  });
});
