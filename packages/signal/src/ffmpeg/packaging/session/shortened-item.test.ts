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
      expect(shortenedItem(item, behindMs)).toBe(item);
    }
  });

  it("takes all of it off a clip's end, up to a tenth of a second", () => {
    expect(shortenedItem(clip, 37)).toEqual({ ...clip, playDurationMs: 4_963 });
    expect(shortenedItem(clip, 400)).toEqual({
      ...clip,
      playDurationMs: 4_900,
    });
  });

  it("takes from a show only what clips were left to make up and did not", () => {
    expect(shortenedItem(show, 200)).toEqual(show);
    expect(shortenedItem(show, 230)).toEqual({
      ...show,
      playDurationMs: 4_970,
    });
  });

  it("takes all of it off a black tail and not the media, and never removes the tail", () => {
    const tailed = { ...show, blackTailMs: 300 };
    const barely = { ...show, blackTailMs: 40 };
    expect(shortenedItem(tailed, 160)).toEqual({ ...tailed, blackTailMs: 140 });
    expect(shortenedItem(barely, 60)).toEqual({ ...barely, blackTailMs: 1 });
  });

  it("takes all of it off off-air time", () => {
    expect(shortenedItem(offAirSignalItem(), 160)).toEqual(
      offAirSignalItem({ airtimeMs: 59_840 }),
    );
  });

  it("leaves a clip that a cut made very short alone", () => {
    const cut = { ...clip, playDurationMs: 999 };
    expect(shortenedItem(cut, 90)).toEqual(cut);
  });
});
