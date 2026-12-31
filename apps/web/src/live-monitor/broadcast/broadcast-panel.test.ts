// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { BroadcastState } from "../../http/contracts/broadcast.js";
import {
  cartoonBroadcast,
  vaapiEncoder,
} from "../../testing/admin-fixtures.js";
import { BroadcastPanel } from "./broadcast-panel.js";

afterEach(cleanup);

/** Renders the cartoon's broadcast with `overrides`, and reads each line by its label. */
function panelLines(
  overrides: Partial<BroadcastState> = {},
): Record<string, string[]> {
  const { container } = render(
    createElement(BroadcastPanel, {
      broadcast: { ...cartoonBroadcast, ...overrides },
      clip: null,
    }),
  );
  return Object.fromEntries(
    [...container.querySelectorAll("dt")].map((label) => {
      const value = label.nextElementSibling!;
      const sentences = [...value.querySelectorAll("li")];
      return [
        label.textContent,
        (sentences.length > 0 ? sentences : [value]).map(
          (line) => line.textContent,
        ),
      ];
    }),
  );
}

const STOPPED =
  "The graphics chip stopped encoding after repeated errors, so the processor is doing it. Test it again in Account Settings.";
const OFF_AIR = {
  item: { type: "off_air" },
  plan: {
    ...cartoonBroadcast.plan,
    reasons: [{ rule: "previous_item" }],
  },
} satisfies Partial<BroadcastState>;
const { sourceFacts } = cartoonBroadcast.item;

it("explains the airing file, what is sent, and why", () => {
  expect(panelLines()).toEqual({
    Source: ["640x480 4:3, 15 fps, MPEG-4, progressive (detected), stereo"],
    Sending: [
      "640x480, 15 fps, H.264 on the processor, Normal quality, Medium effort",
    ],
    Because: [
      "Picture size is Match each show, so the file keeps its size.",
      "The frame rate follows the file's, so no frame is repeated.",
      "No graphics chip found that can encode, so the processor does.",
      "Picture quality comes from the channel's Broadcast tab.",
      "Effort comes from the channel's Broadcast tab.",
      "Sound goes out in stereo, the same for every program on the channel.",
    ],
  });
});

it.each([
  [
    "a widescreen DVD by the shape it shows at",
    {
      ...sourceFacts,
      video: {
        ...sourceFacts.video,
        width: 720,
        sampleAspectRatio: { num: 32, den: 27 },
      },
    },
    "720x480 (shown as 854x480) 16:9, 15 fps, MPEG-4, progressive (detected), stereo",
  ],
  [
    "a wide film without a shape",
    {
      audio: { channels: 6, channelLayout: "5.1(side)" },
      video: {
        ...sourceFacts.video,
        codec: "hevc",
        width: 1920,
        height: 800,
        fieldOrder: null,
        fieldOrderSource: null,
        frameRate: { num: 24_000, den: 1_001 },
      },
    },
    "1920x800, 23.98 fps, HEVC, 5.1",
  ],
  ["a file with sound alone", { ...sourceFacts, video: null }, "stereo"],
  [
    "a file the scan could not make out",
    { video: null, audio: null },
    "Could not be read",
  ],
  ["a file no scan has read", null, "Rescan to read file details"],
] as const)("describes %s", (_case, facts, line) => {
  expect(
    panelLines({ item: { type: "program", sourceFacts: facts } }).Source,
  ).toEqual([line]);
});

it("names the graphics chip, never its device, and no effort where it has none", () => {
  const video = {
    encoder: "h264_vaapi",
    device: "/dev/dri/renderD128",
    qp: 18,
  } as const;

  const lines = panelLines({
    plan: { ...cartoonBroadcast.plan, video },
    encoder: vaapiEncoder,
  });

  expect(lines.Sending).toEqual([
    "640x480, 15 fps, H.264 on the graphics chip, Sharper quality",
  ]);
  expect(JSON.stringify(lines)).not.toContain("/dev/");
});

it("says a channel's first program is on Low effort, and why", () => {
  const lines = panelLines({
    plan: {
      ...cartoonBroadcast.plan,
      video: { encoder: "libx264", preset: "veryfast", crf: 26 },
      reasons: [{ rule: "startup", preset: "veryfast" }],
    },
  });

  expect(lines.Sending).toEqual([
    "640x480, 15 fps, H.264 on the processor, Lighter quality, Low effort",
  ]);
  expect(lines.Because).toEqual([
    "kraziTV starts a channel on Low so it comes on quickly.",
  ]);
});

it("has no source line for the off-air card, which has no file", () => {
  expect(panelLines(OFF_AIR)).toEqual({
    Sending: [
      "640x480, 15 fps, H.264 on the processor, Normal quality, Medium effort",
    ],
    Because: [
      "The off-air card keeps the size and frame rate of what aired before it.",
    ],
  });
});

it.each([
  [
    { code: "media_unavailable" },
    "The program's file is missing or can't be opened. Check the Media Library.",
  ],
  [
    { code: "packaging_failed", reason: "item_readiness_timeout" },
    "The program took too long to start.",
  ],
  [
    { code: "packaging_failed", reason: "output_stalled" },
    "The program stopped partway through.",
  ],
  [
    { code: "packaging_failed", reason: "premature_exit" },
    "The program ended before it could start.",
  ],
  [
    { code: "packaging_start_failed" },
    "The program could not be played. Its file may be missing or damaged; check the Media Library.",
  ],
  [
    { code: "packaging_failed" },
    "The program could not be played. Its file may be missing or damaged; check the Media Library.",
  ],
] satisfies [NonNullable<BroadcastState["standIn"]>, string][])(
  "says the offline card is showing and why for %o",
  (standIn, sentence) => {
    const lines = panelLines({ standIn });

    expect(lines.Sending).toEqual(["Showing the Programming offline card"]);
    expect(lines.Because).toEqual([sentence]);
    // The owner still sees which file it was.
    expect(lines.Source).toHaveLength(1);
  },
);

it.each([
  ["the off-air card", OFF_AIR],
  ["the offline card", { standIn: { code: "media_unavailable" } }],
] satisfies [string, Partial<BroadcastState>][])(
  "says the graphics chip stopped while %s airs, whose plan cannot",
  (_case, broadcast) => {
    const stopped = {
      ...vaapiEncoder,
      active: null,
      disabledAfterFailure: true,
    };

    expect(panelLines({ ...broadcast, encoder: stopped }).Because).toEqual([
      expect.any(String),
      STOPPED,
    ]);
    cleanup();
    // The owner turned the chip off since, so testing it again changes nothing.
    expect(
      panelLines({ ...broadcast, encoder: { ...stopped, choice: "software" } })
        .Because,
    ).not.toContain(STOPPED);
  },
);
