import { expect, it } from "vitest";
import type {
  BroadcastState,
  PlanReason,
} from "../../http/contracts/broadcast.js";
import {
  cartoonBroadcast,
  vaapiEncoder,
} from "../../testing/admin-fixtures.js";
import { CHIP_STOPPED, planReasonWords } from "./plan-reason-words.js";

/** Words a plan with only these reasons, on a server whose check failed unless told otherwise. */
function wordsFor(
  reasons: PlanReason[],
  encoder: Partial<BroadcastState["encoder"]> = {},
) {
  return planReasonWords({
    plan: { ...cartoonBroadcast.plan, reasons },
    encoder: { ...cartoonBroadcast.encoder, ...encoder },
  });
}

const NATIVE = {
  rule: "native_canvas",
  from: "3840x2160",
  to: "3840x2160",
} as const;

// Keyed by rule, so one added to the contract fails the typecheck here too.
const SENTENCES: Record<PlanReason["rule"], [PlanReason, string][]> = {
  hint: [
    [{ rule: "hint", hint: "play_safe" }, "You marked this file Play it safe."],
    [
      { rule: "hint", hint: "shape" },
      "You marked this file as having black bars, so they are cropped off.",
    ],
    [
      { rule: "hint", hint: "progressive" },
      "You marked this file progressive.",
    ],
  ],
  native_canvas: [
    [NATIVE, "Picture size is Match each show, so the file keeps its size."],
    [
      { rule: "native_canvas", from: "720x480", to: "854x480" },
      "Picture size is Match each show, so the picture airs at its own size, 854x480.",
    ],
  ],
  native_frame_rate: [
    [
      { rule: "native_frame_rate", fps: "23.976" },
      "The frame rate follows the file's, so no frame is repeated.",
    ],
  ],
  default_frame_rate: [
    [
      { rule: "default_frame_rate", because: "fixed" },
      "A picture fitted to one size airs at 30 fps.",
    ],
    [
      { rule: "default_frame_rate", because: "unknown" },
      "There is no known frame rate to match, so it airs at 30 fps.",
    ],
    [
      { rule: "default_frame_rate", because: "too_low" },
      "The file's frame rate is too low to broadcast, so it airs at 30 fps.",
    ],
  ],
  ceiling: [
    [
      { rule: "ceiling", ceiling: 720 },
      "The picture is larger than the channel's Picture size, so it is scaled down to fit.",
    ],
  ],
  ceiling_unavailable: [
    [
      { rule: "ceiling_unavailable", saved: 2160 },
      "The channel's saved Picture size is not available now, so it airs at 1080p at most.",
    ],
  ],
  fixed_canvas: [
    [
      { rule: "fixed_canvas" },
      "Picture size is Always, so every show is fitted to one size.",
    ],
  ],
  pillarbox: [
    [
      { rule: "pillarbox" },
      "4:3 shows is Fit a widescreen picture, so bars are drawn in at the sides.",
    ],
  ],
  unknown_facts: [
    [
      { rule: "unknown_facts", fallback: "default_canvas" },
      "The file's details are unknown, so it gets the channel's fixed size. Rescan to read them.",
    ],
  ],
  no_video: [
    [
      { rule: "no_video" },
      "There is no picture to match, so it gets the channel's full size.",
    ],
  ],
  previous_item: [
    [
      { rule: "previous_item" },
      "The off-air card keeps the size and frame rate of what aired before it.",
    ],
  ],
  show_canvas: [
    [
      { rule: "show_canvas" },
      "A break follows the shape and frame rate of the show it belongs to.",
    ],
  ],
  deinterlace: [
    [
      { rule: "deinterlace", because: "header" },
      "The file says it is interlaced, so kraziTV fixes the combing.",
    ],
    [
      { rule: "deinterlace", because: "detected" },
      "The scan saw interlacing in the picture, so kraziTV fixes the combing.",
    ],
    [
      { rule: "deinterlace", because: "hint" },
      "You marked this file interlaced.",
    ],
    [
      { rule: "deinterlace", because: "always" },
      "Interlacing is Always fix, so kraziTV fixes every file.",
    ],
  ],
  station_bug: [
    [
      { rule: "station_bug" },
      "The logo in the corner comes from the channel's Branding tab.",
    ],
  ],
  encoder: [
    [
      { rule: "encoder", name: "h264_vaapi", because: "hardware" },
      "kraziTV found a graphics chip that can encode, so it does.",
    ],
    [
      { rule: "encoder", name: "libx264", because: "software_only" },
      "Video encoder is Software only, so the processor does it.",
    ],
    [
      { rule: "encoder", name: "libx264", because: "none_found" },
      "No graphics chip found that can encode, so the processor does.",
    ],
    [
      { rule: "encoder", name: "libx264", because: "retry" },
      "The graphics chip could not start this program, so the processor does it instead.",
    ],
    [
      { rule: "encoder", name: "libx264", because: "disabled_after_failure" },
      "The graphics chip stopped encoding after repeated errors, so the processor is doing it. Test it again in Account Settings.",
    ],
  ],
  quality: [
    [
      { rule: "quality", crf: 23 },
      "Picture quality comes from the channel's Broadcast tab.",
    ],
  ],
  effort: [
    [
      { rule: "effort", preset: "slow" },
      "Effort comes from the channel's Broadcast tab.",
    ],
  ],
  startup: [
    [
      { rule: "startup", preset: "veryfast" },
      "kraziTV starts a channel on Low so it comes on quickly.",
    ],
  ],
  clip_volume: [
    [
      { rule: "clip_volume", follows: "show", gainDb: -12.5 },
      "A break follows the volume of the show around it, so this airs 12.5 dB quieter.",
    ],
    [
      { rule: "clip_volume", follows: "show", gainDb: 3 },
      "A break follows the volume of the show around it, so this airs up to 3 dB louder.",
    ],
    [
      { rule: "clip_volume", follows: "typical", gainDb: -6 },
      "There is no show's volume to follow here, so this follows a typical one and airs 6 dB quieter.",
    ],
    [
      { rule: "clip_volume", follows: "typical", gainDb: 0 },
      "There is no show's volume to follow here, so this follows a typical one and keeps its own volume.",
    ],
  ],
  unmeasured_clip_volume: [
    [
      { rule: "unmeasured_clip_volume", gainDb: 0 },
      "kraziTV hasn't measured how loud this is, so it keeps its own volume.",
    ],
    [
      { rule: "unmeasured_clip_volume", gainDb: -11 },
      "kraziTV hasn't measured how loud this is, and the show around it is quiet, so it airs 11 dB quieter.",
    ],
  ],
  sound: [
    [
      { rule: "sound", layout: "stereo" },
      "Sound goes out in stereo, the same for every program on the channel.",
    ],
    [
      { rule: "sound", layout: "5.1" },
      "Sound goes out in 5.1, the same for every program on the channel.",
    ],
  ],
};

it.each(Object.values(SENTENCES).flat())("words %o", (reason, sentence) => {
  expect(wordsFor([reason])).toEqual([sentence]);
});

it.each([
  { rule: "ceiling", ceiling: 1080 },
  { rule: "pillarbox" },
] satisfies PlanReason[])(
  "never says the file keeps its size when $rule changes it",
  (reason) => {
    expect(wordsFor([NATIVE, reason])[0]).toBe(
      "Picture size is Match each show, so kraziTV starts from the picture's own size, 3840x2160.",
    );
  },
);

it("credits Play it safe, not the channel's setting, for the fixed size it causes", () => {
  expect(
    wordsFor([{ rule: "hint", hint: "play_safe" }, { rule: "fixed_canvas" }]),
  ).toEqual([
    "You marked this file Play it safe.",
    "Play it safe fits the picture to the channel's full size.",
  ]);
});

it("says why a break may air smaller than its show", () => {
  expect(
    wordsFor([
      { rule: "ceiling_unavailable", saved: 1440 },
      { rule: "show_canvas" },
    ]),
  ).toEqual([
    "The channel's saved Picture size is not available now, so it airs at 1080p at most.",
    "A break follows the shape and frame rate of the show it belongs to.",
  ]);
});

it("blames the size in use, not the saved one, once the saved size is unavailable", () => {
  expect(
    wordsFor([
      { rule: "ceiling_unavailable", saved: 2160 },
      { rule: "native_canvas", from: "2560x1440", to: "2560x1440" },
      { rule: "ceiling", ceiling: 1080 },
    ]),
  ).toEqual([
    "The channel's saved Picture size is not available now, so it airs at 1080p at most.",
    "Picture size is Match each show, so kraziTV starts from the picture's own size, 2560x1440.",
    "The picture is larger than 1080p, so it is scaled down to fit.",
  ]);
});

const NONE_FOUND: PlanReason = {
  rule: "encoder",
  name: "libx264",
  because: "none_found",
};

it.each([
  [
    "a chip that is there but too slow",
    { candidates: [{ name: "h264_vaapi", status: "too_slow", detail: "" }] },
    "The graphics chip found is too slow, so the processor does it.",
  ],
  [
    "a program planned before the first check ended",
    { checking: true, candidates: [] },
    "No graphics chip had been found when this started, so the processor does it.",
  ],
  [
    "a program planned before a chip was found",
    vaapiEncoder,
    "No graphics chip had been found when this started, so the processor does it.",
  ],
] satisfies [string, Partial<BroadcastState["encoder"]>, string][])(
  "never says no chip was found for %s",
  (_case, encoder, sentence) => {
    expect(wordsFor([NONE_FOUND], encoder)).toEqual([sentence]);
  },
);

it("says the chip stopped for the retry whose failure turned it off", () => {
  expect(
    wordsFor([{ rule: "encoder", name: "libx264", because: "retry" }], {
      disabledAfterFailure: true,
    }),
  ).toEqual([CHIP_STOPPED]);
});

it.each([
  { rule: "from_the_future" },
  { ...NONE_FOUND, because: "from_the_future" },
  { rule: "hint", hint: "from_the_future" },
])("leaves out a reason a newer server gives: %o", (reason) => {
  expect(wordsFor([reason as unknown as PlanReason, NATIVE])).toHaveLength(1);
});
