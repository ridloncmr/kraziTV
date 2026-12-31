import { describe, expect, it } from "vitest";

import { offAirSignalItem } from "../testing/off-air-signal-item.js";
import { programSignalItem } from "../testing/program-signal-item.js";
import { SOFTWARE_ENCODER } from "../video-encoder/contracts.js";
import { DEFAULT_BROADCAST_PROFILE } from "./contracts.js";
import { planPackaging } from "./plan-packaging.js";
import { planVolume } from "./plan-volume.js";

/** Plans the volume of a clip, from what is known of it and the show around it. */
const planClip = (ownLufs: number | null, programLufs: number | null) =>
  planVolume(programSignalItem({ clipLoudness: { ownLufs, programLufs } }));

describe("planVolume", () => {
  it.each([
    ["a loud clip in a quiet show", -14, -27, "show", -13],
    ["a quiet clip in a loud show", -27, -18.4, "show", 8.6],
    ["a clip as loud as its show", -20, -20, "show", 0],
    [
      "a clip in an unmeasured show or between shows",
      -14,
      null,
      "typical",
      -10,
    ],
    ["a nearly silent clip, raised only so far", -60, -20, "show", 12],
    ["a very loud clip in a very quiet show", -6, -45, "show", -39],
    ["figures finer than a tenth", -14.04, -27.31, "show", -13.3],
  ] as const)("matches %s", (_label, own, program, follows, gainDb) => {
    expect(planClip(own, program)).toEqual({
      value: gainDb,
      reasons: [{ rule: "clip_volume", follows, gainDb }],
    });
  });

  it.each([
    ["leaves it alone in a loud show", -14, 0],
    ["leaves it alone in an unmeasured show or between shows", null, 0],
    ["lowers it in a quiet show, as if it were typical", -35, -11],
  ])("never raises an unmeasured clip: %s", (_label, programLufs, gainDb) => {
    expect(planClip(null, programLufs)).toEqual({
      value: gainDb,
      reasons: [{ rule: "unmeasured_clip_volume", gainDb }],
    });
  });

  it.each([
    ["a program", programSignalItem()],
    [
      "a clip with no sound",
      programSignalItem({
        hasAudio: false,
        clipLoudness: { ownLufs: null, programLufs: -14 },
      }),
    ],
    ["off-air time", offAirSignalItem()],
  ])("leaves %s alone", (_label, item) => {
    expect(planVolume(item)).toEqual({ value: 0, reasons: [] });
  });

  it("puts the gain and its reason in the item's plan", () => {
    const clip = programSignalItem({
      clipLoudness: { ownLufs: -14, programLufs: -27 },
    });

    const plan = planPackaging(clip, {
      profile: DEFAULT_BROADCAST_PROFILE,
      encoder: SOFTWARE_ENCODER,
      startsSession: false,
      previous: undefined,
    });

    expect(plan.gainDb).toBe(-13);
    expect(plan.reasons).toContainEqual({
      rule: "clip_volume",
      follows: "show",
      gainDb: -13,
    });
  });
});
