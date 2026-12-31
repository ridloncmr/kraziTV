import { describe, expect, it } from "vitest";

import { offAirSignalItem } from "../../../testing/off-air-signal-item.js";
import { programSignalItem } from "../../../testing/program-signal-item.js";
import { shortenedItem } from "./shortened-item.js";

const whole = programSignalItem({ playDurationMs: 5_000 });

describe("what an item gives up to bring the broadcast back on schedule", () => {
  it.each([0, -40])("leaves an item whole at %i ms behind", (behindMs) => {
    expect(shortenedItem(whole, behindMs)).toBe(whole);
  });

  it("takes all of it off an item's end, up to a quarter of a second", () => {
    expect(shortenedItem(whole, 37)).toEqual({
      ...whole,
      playDurationMs: 4_963,
    });
    expect(shortenedItem(whole, 400)).toEqual({
      ...whole,
      playDurationMs: 4_750,
    });
  });

  it("takes nothing from a part of a program that goes on after a break", () => {
    const part = { ...whole, stopsMidMedia: true };
    expect(shortenedItem(part, 1_000)).toBe(part);
  });

  it("takes nothing from off-air time", () => {
    const offAir = offAirSignalItem();
    expect(shortenedItem(offAir, 1_000)).toBe(offAir);
  });

  it("takes it off a black tail that is long enough", () => {
    const tailed = { ...whole, blackTailMs: 300 };
    expect(shortenedItem(tailed, 160)).toEqual({ ...tailed, blackTailMs: 140 });
  });

  it("takes from the media what a black tail is too short to give", () => {
    const barely = { ...whole, blackTailMs: 20 };
    expect(shortenedItem(barely, 60)).toEqual({
      ...barely,
      blackTailMs: 1,
      playDurationMs: 4_959,
    });
  });

  it("leaves an item that a cut made very short alone", () => {
    const cut = { ...whole, playDurationMs: 1_999 };
    expect(shortenedItem(cut, 90)).toBe(cut);
  });
});
