import { describe, expect, it } from "vitest";

import { offAirSignalItem } from "../testing/off-air-signal-item.js";
import { VAAPI } from "../testing/packager-harness.js";
import {
  programSignalItem,
  type ProgramSignalItem,
} from "../testing/program-signal-item.js";
import { SOFTWARE_ENCODER } from "../video-encoder/contracts.js";
import {
  DEFAULT_BROADCAST_PROFILE,
  type BroadcastProfile,
  type StationBug,
} from "./contracts.js";
import { planPackaging } from "./plan-packaging.js";

const BUG: StationBug = {
  logoPath: "C:/private/branding/logo.png",
  corner: "top_right",
  size: "medium",
  opacity: 0.7,
};

/** The facts of a square-pixel file of a size. */
const factsOf = (
  width: number,
  height: number,
): ProgramSignalItem["sourceFacts"] => ({
  video: {
    codec: "h264",
    width,
    height,
    sampleAspectRatio: { num: 1, den: 1 },
    fieldOrder: "progressive",
    fieldOrderSource: "header",
    frameRate: { num: 30, den: 1 },
  },
  audio: null,
});

/** Plans an item on a channel, on the processor unless told otherwise. */
const planOn = (
  item: Parameters<typeof planPackaging>[0],
  profile: Partial<BroadcastProfile> = {},
  context: Partial<Parameters<typeof planPackaging>[1]> = {},
) =>
  planPackaging(item, {
    profile: { ...DEFAULT_BROADCAST_PROFILE, ...profile },
    encoder: SOFTWARE_ENCODER,
    startsSession: false,
    previous: undefined,
    ...context,
  });

/** Plans a file of a size that carries a bug. */
const planBug = (
  [width, height]: readonly [number, number],
  bug: Partial<StationBug> = {},
  profile: Partial<BroadcastProfile> = {},
) =>
  planOn(
    programSignalItem({
      sourceFacts: factsOf(width, height),
      stationBug: { ...BUG, ...bug },
    }),
    profile,
  );

describe("planPackaging station bug", () => {
  it.each([
    ["small", 0.06],
    ["medium", 0.09],
    ["large", 0.12],
  ] as const)(
    "makes a %s bug the same relative size and distance at every resolution",
    (size, fraction) => {
      for (const frame of [
        [854, 480],
        [1280, 720],
        [1920, 1080],
      ] as const) {
        const { stationBug } = planBug(frame, { size });
        const [, canvasHeight] = frame;

        // Rounding to an even length moves each by at most a pixel.
        const height = stationBug?.box.height ?? 0;
        const margin = stationBug?.margin ?? 0;
        expect(Math.abs(height - canvasHeight * fraction)).toBeLessThanOrEqual(
          1,
        );
        expect(Math.abs(margin - canvasHeight * 0.04)).toBeLessThanOrEqual(1);
      }
    },
  );

  it("gives the whole bug in even canvas pixels, and says so in one reason", () => {
    const plan = planBug([1920, 1080], { size: "large", opacity: 0.25 });

    expect(plan.stationBug).toEqual({
      corner: "top_right",
      box: { width: 480, height: 130 },
      margin: 44,
      opacity: 0.25,
      colorMatrix: "bt709",
    });
    expect(
      plan.reasons.filter(({ rule }) => rule === "station_bug"),
    ).toHaveLength(1);
  });

  it.each(["top_left", "top_right", "bottom_left", "bottom_right"] as const)(
    "keeps the owner's corner, %s, the same distance from both edges",
    (corner) => {
      expect(planBug([1280, 720], { corner }).stationBug).toMatchObject({
        corner,
        margin: 28,
      });
    },
  );

  it.each([
    ["its own 4:3 canvas", {}, { width: 640, height: 480 }, 160, 44, 20],
    [
      "a fixed 16:9 canvas, on a bar",
      { sizeMode: "fixed", ceiling: 720 },
      { width: 1280, height: 720 },
      320,
      64,
      28,
    ],
    [
      "a canvas with bars drawn in",
      { narrowAspect: "pillarbox" },
      { width: 854, height: 480 },
      212,
      44,
      20,
    ],
  ] as const)(
    "sizes a 4:3 show's bug by %s",
    (_label, profile, canvas, width, height, margin) => {
      const plan = planBug([640, 480], {}, profile);

      expect(plan.canvas).toEqual(canvas);
      expect(plan.stationBug).toMatchObject({ box: { width, height }, margin });
    },
  );

  it.each([
    [1920, 1080, 480],
    // A quarter is 213.5, and 320.5, which round down to an even length.
    [854, 480, 212],
    [1282, 720, 320],
  ])(
    "bounds a wide logo by a quarter of a %ix%i canvas's width at every size, never a pixel more",
    (width, height, bound) => {
      for (const size of ["small", "medium", "large"] as const) {
        const { stationBug } = planBug([width, height], { size });

        expect(stationBug?.box.width).toBe(bound);
      }
    },
  );

  it.each([
    ["a 480p file", [720, 480], {}, "smpte170m"],
    ["a 576p file", [720, 576], {}, "smpte170m"],
    ["a 1280x536 film", [1280, 536], {}, "bt709"],
    ["a 1080p file", [1920, 1080], {}, "bt709"],
    ["a 1080p file aired at 480p", [1920, 1080], { ceiling: 480 }, "bt709"],
    [
      "a 480p file aired at 1080p",
      [720, 480],
      { sizeMode: "fixed" },
      "smpte170m",
    ],
  ] as const)(
    "names the matrix %s is stored in",
    (_label, frame, profile, matrix) => {
      expect(planBug(frame, {}, profile).stationBug?.colorMatrix).toBe(matrix);
    },
  );

  it.each([
    ["with unknown facts", {}],
    ["with no picture", { hasVideo: false }],
  ])("goes by the canvas for a program %s", (_label, overrides) => {
    const item = programSignalItem({ stationBug: BUG, ...overrides });

    expect(planOn(item).stationBug?.colorMatrix).toBe("bt709");
    expect(planOn(item, { ceiling: 480 }).stationBug?.colorMatrix).toBe(
      "smpte170m",
    );
  });

  it("changes nothing else in the plan, and adds nothing for an item without one", () => {
    const item = programSignalItem({ sourceFacts: factsOf(1920, 1080) });
    const plain = planOn(item);
    const { stationBug, reasons, ...rest } = planOn({
      ...item,
      stationBug: BUG,
    });

    expect(plain).not.toHaveProperty("stationBug");
    expect(stationBug).toBeDefined();
    expect({
      ...rest,
      reasons: reasons.filter(({ rule }) => rule !== "station_bug"),
    }).toEqual(plain);
  });

  it("gives a card none, though it follows a program that had one", () => {
    const previous = planBug([1920, 1080]);
    const card = planOn(offAirSignalItem(), {}, { previous });

    expect(card).not.toHaveProperty("stationBug");
    expect(card.reasons).not.toContainEqual({ rule: "station_bug" });
  });

  it("plans the same bug on a graphics chip and for its software retry", () => {
    const item = programSignalItem({
      sourceFacts: factsOf(1920, 1080),
      stationBug: BUG,
    });
    const chip = planOn(item, {}, { encoder: VAAPI });
    const retry = planOn(
      item,
      {},
      { encoder: { hardware: null, because: "retry" } },
    );

    expect(chip.video.encoder).toBe("h264_vaapi");
    expect(retry.video.encoder).toBe("libx264");
    expect(retry.stationBug).toBeDefined();
    expect(retry.stationBug).toEqual(chip.stationBug);
  });

  it("keeps the logo's path out of the plan, which logs and screens show", () => {
    expect(JSON.stringify(planBug([1920, 1080]))).not.toContain("private");
  });
});
