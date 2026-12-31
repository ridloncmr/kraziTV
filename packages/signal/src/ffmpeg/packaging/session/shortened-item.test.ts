import { describe, expect, it } from "vitest";

import { offAirSignalItem } from "../../../testing/off-air-signal-item.js";
import { programSignalItem } from "../../../testing/program-signal-item.js";
import { shortenedItem } from "./shortened-item.js";

const show = programSignalItem({ playDurationMs: 5_000 });
const clip = programSignalItem({
  playDurationMs: 5_000,
  canvasSource: { sourceFacts: null, sourceHints: null },
});

describe("what an item gives up to bring the broadcast back on schedule", () => {
  it.each([0, -40])("leaves every item whole at %i ms behind", (behindMs) => {
    for (const item of [show, clip, offAirSignalItem()]) {
      expect(shortenedItem(item, behindMs, false)).toBe(item);
    }
  });

  it("takes all of it off a clip's end, up to a tenth of a second", () => {
    expect(shortenedItem(clip, 37, false)).toEqual({
      ...clip,
      playDurationMs: 4_963,
    });
    expect(shortenedItem(clip, 400, false)).toEqual({
      ...clip,
      playDurationMs: 4_900,
    });
  });

  it("takes from a show only what clips were left to make up and did not", () => {
    expect(shortenedItem(show, 200, false)).toEqual(show);
    expect(shortenedItem(show, 230, false)).toEqual({
      ...show,
      playDurationMs: 4_970,
    });
  });

  it("takes nothing from a show after a clip until a card could not have added it", () => {
    expect(shortenedItem(show, 1_000, true)).toEqual(show);
    expect(shortenedItem(show, 1_030, true)).toEqual({
      ...show,
      playDurationMs: 4_970,
    });
    expect(shortenedItem(clip, 37, true)).toEqual({
      ...clip,
      playDurationMs: 4_963,
    });
  });

  it("takes all of it off a black tail that is long enough", () => {
    const tailed = { ...show, blackTailMs: 300 };
    expect(shortenedItem(tailed, 160, false)).toEqual({
      ...tailed,
      blackTailMs: 140,
    });
  });

  it("takes from the media what a black tail is too short to give", () => {
    const barely = { ...show, blackTailMs: 20 };
    expect(shortenedItem(barely, 60, false)).toEqual({
      ...barely,
      blackTailMs: 1,
      playDurationMs: 4_959,
    });
  });

  it("takes all of it off off-air time", () => {
    expect(shortenedItem(offAirSignalItem(), 160, false)).toEqual(
      offAirSignalItem({ airtimeMs: 59_840 }),
    );
  });

  it("leaves a clip that a cut made very short alone", () => {
    const cut = { ...clip, playDurationMs: 1_999 };
    expect(shortenedItem(cut, 90, false)).toEqual(cut);
  });
});
