import { describe, expect, it } from "vitest";

import type { SignalPlayoutItem } from "../signal-packager/contracts.js";
import { offAirSignalItem } from "../testing/off-air-signal-item.js";
import { programSignalItem } from "../testing/program-signal-item.js";
import {
  SOFTWARE_ENCODER,
  type CurrentEncoder,
} from "../video-encoder/contracts.js";
import {
  DEFAULT_BROADCAST_PROFILE,
  type BroadcastProfile,
} from "./contracts.js";
import { planVideo } from "./plan-video.js";

const VAAPI: CurrentEncoder = {
  hardware: { name: "h264_vaapi", device: "/dev/dri/renderD129" },
  maxCeiling: 1440,
};
const NVENC: CurrentEncoder = {
  hardware: { name: "h264_nvenc" },
  maxCeiling: 2160,
};

const program = programSignalItem();
/** A program whose session, when it starts one, bursts the join backlog. */
const joined = programSignalItem({ mediaOffsetMs: 90_000 });
const offAir = offAirSignalItem();

const plan = (
  item: SignalPlayoutItem,
  encoder: CurrentEncoder,
  profile: Partial<BroadcastProfile> = {},
  startsSession = false,
): ReturnType<typeof planVideo> =>
  planVideo(
    item,
    { ...DEFAULT_BROADCAST_PROFILE, ...profile },
    encoder,
    startsSession,
  );

const QUALITIES = [
  { quality: "better", crf: 20, qp: 18, cq: 20 },
  { quality: "normal", crf: 23, qp: 21, cq: 23 },
  { quality: "smaller", crf: 26, qp: 24, cq: 26 },
] as const;
const EFFORTS = [
  { effort: "low", x264: "veryfast", nvenc: "p2" },
  { effort: "medium", x264: "medium", nvenc: "p4" },
  { effort: "high", x264: "slow", nvenc: "p6" },
  { effort: "highest", x264: "slower", nvenc: "p7" },
] as const;
const TABLE = QUALITIES.flatMap((quality) =>
  EFFORTS.map((effort) => ({ ...quality, ...effort })),
);

describe("planVideo", () => {
  it.each(TABLE)(
    "encodes $quality quality at $effort effort with x264",
    ({ quality, effort, crf, x264: preset }) => {
      expect(plan(program, SOFTWARE_ENCODER, { quality, effort })).toEqual({
        value: { encoder: "libx264", preset, crf },
        reasons: [
          { rule: "encoder", name: "libx264", because: "none_found" },
          { rule: "quality", crf },
          { rule: "effort", preset },
        ],
      });
    },
  );

  it.each(TABLE)(
    "encodes $quality quality with VAAPI, which has no $effort effort",
    ({ quality, effort, qp }) => {
      expect(plan(program, VAAPI, { quality, effort })).toEqual({
        value: { encoder: "h264_vaapi", device: "/dev/dri/renderD129", qp },
        reasons: [
          { rule: "encoder", name: "h264_vaapi", because: "hardware" },
          { rule: "quality", qp },
        ],
      });
    },
  );

  it.each(TABLE)(
    "encodes $quality quality at $effort effort with NVENC",
    ({ quality, effort, cq, nvenc: preset }) => {
      expect(plan(program, NVENC, { quality, effort })).toEqual({
        value: { encoder: "h264_nvenc", preset, cq },
        reasons: [
          { rule: "encoder", name: "h264_nvenc", because: "hardware" },
          { rule: "quality", cq },
          { rule: "effort", preset },
        ],
      });
    },
  );

  it.each([
    "software_only",
    "none_found",
    "retry",
    "disabled_after_failure",
  ] as const)("says a program is in software because %s", (because) => {
    expect(plan(program, { hardware: null, because })).toMatchObject({
      value: { encoder: "libx264" },
      reasons: expect.arrayContaining([
        { rule: "encoder", name: "libx264", because },
      ]),
    });
  });

  it("starts a session joined in progress on veryfast, at the saved quality", () => {
    const profile = { quality: "better", effort: "highest" } as const;

    expect(plan(joined, SOFTWARE_ENCODER, profile, true)).toEqual({
      value: { encoder: "libx264", preset: "veryfast", crf: 20 },
      reasons: [
        { rule: "encoder", name: "libx264", because: "none_found" },
        { rule: "quality", crf: 20 },
        { rule: "startup", preset: "veryfast" },
      ],
    });
    // The same item prepared later has its lead to hide the startup.
    expect(plan(joined, SOFTWARE_ENCODER, profile).value).toMatchObject({
      preset: "slower",
    });
  });

  it.each([
    ["at its media's start", program],
    [
      "with a black tail",
      programSignalItem({ mediaOffsetMs: 90_000, blackTailMs: 5_000 }),
    ],
    ["on off-air time", offAir],
  ])("keeps the effort for a session starting %s", (_label, item) => {
    expect(plan(item, SOFTWARE_ENCODER, {}, true).reasons.at(-1)).toEqual({
      rule: "effort",
      preset: "medium",
    });
  });

  it.each([
    ["VAAPI", VAAPI],
    ["NVENC", NVENC],
  ])("starts a session on %s as it prepares any item", (_label, encoder) => {
    expect(plan(joined, encoder, {}, true)).toEqual(plan(joined, encoder));
  });

  it.each([
    ["VAAPI", VAAPI],
    ["NVENC", NVENC],
  ])(
    "encodes off-air time in software even with %s active",
    (_label, encoder) => {
      expect(plan(offAir, encoder)).toEqual({
        value: { encoder: "libx264", preset: "medium", crf: 23 },
        reasons: [
          { rule: "quality", crf: 23 },
          { rule: "effort", preset: "medium" },
        ],
      });
    },
  );
});
