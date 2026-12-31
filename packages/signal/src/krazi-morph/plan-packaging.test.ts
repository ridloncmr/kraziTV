import { describe, expect, it } from "vitest";

import type { SourceFacts, SourceHints } from "../playout/contracts.js";
import type { SignalPlayoutItem } from "../signal-packager/contracts.js";
import { offAirSignalItem } from "../testing/off-air-signal-item.js";
import {
  programSignalItem,
  type ProgramSignalItem,
} from "../testing/program-signal-item.js";
import {
  SOFTWARE_ENCODER,
  type CurrentEncoder,
} from "../video-encoder/contracts.js";
import {
  DEFAULT_BROADCAST_PROFILE,
  type BroadcastProfile,
  type PackagingPlan,
  type PlanReason,
} from "./contracts.js";
import { planPackaging } from "./plan-packaging.js";

type VideoFacts = NonNullable<SourceFacts["video"]>;

const NTSC = { num: 30_000, den: 1_001 };
const FILM = { num: 24_000, den: 1_001 };

const video = (
  width: number,
  height: number,
  overrides: Partial<VideoFacts> = {},
): VideoFacts => ({
  codec: "h264",
  width,
  height,
  sampleAspectRatio: { num: 1, den: 1 },
  fieldOrder: "progressive",
  fieldOrderSource: "header",
  frameRate: FILM,
  ...overrides,
});

const programOf = (facts: VideoFacts, mediaOffsetMs = 0): SignalPlayoutItem =>
  programSignalItem({
    sourceFacts: { video: facts, audio: null },
    mediaOffsetMs,
  });

const offAir = offAirSignalItem();

/** Plans an item prepared during a session, where no startup rule applies. */
const plan = (
  item: SignalPlayoutItem,
  profile: Partial<BroadcastProfile> = {},
  previous?: PackagingPlan,
  encoder: CurrentEncoder = SOFTWARE_ENCODER,
): PackagingPlan =>
  planPackaging(item, {
    profile: { ...DEFAULT_BROADCAST_PROFILE, ...profile },
    encoder,
    startsSession: false,
    previous,
  });

/** Plans a session's first item. */
const planFirst = (
  item: SignalPlayoutItem,
  profile: Partial<BroadcastProfile> = {},
  encoder: CurrentEncoder = SOFTWARE_ENCODER,
): PackagingPlan =>
  planPackaging(item, {
    profile: { ...DEFAULT_BROADCAST_PROFILE, ...profile },
    encoder,
    startsSession: true,
    previous: undefined,
  });

/** A graphics chip that keeps up with frames of this height. */
const vaapiUpTo = (maxCeiling: 1080 | 1440 | 2160): CurrentEncoder => ({
  hardware: { name: "h264_vaapi", device: "/dev/dri/renderD128" },
  maxCeiling,
});

const sizeOf = ({ canvas }: PackagingPlan): string =>
  `${canvas.width}x${canvas.height}`;

/** What a card says about the default encoding, which is always software. */
const CARD_DEFAULTS: PlanReason[] = [
  { rule: "quality", crf: 23 },
  { rule: "effort", preset: "medium" },
  { rule: "sound", layout: "stereo" },
];
const PROGRAM_DEFAULTS: PlanReason[] = [
  { rule: "encoder", name: "libx264", because: "none_found" },
  ...CARD_DEFAULTS,
];
const NATIVE_FILM: PlanReason = { rule: "native_frame_rate", fps: "23.976" };
const STEREO = { codec: "aac", channels: 2, bitrate: "128k" };
const PILLARBOX: PlanReason = { rule: "pillarbox" };

/** The reasons for a canvas at the item's own size. */
const native = (from: string, to = from): PlanReason => ({
  rule: "native_canvas",
  from,
  to,
});

type SourceCase = {
  source: string;
  item: SignalPlayoutItem;
  /** The canvas and its reasons under `auto`, keeping the item's shape. */
  canvas: string;
  canvasReasons: PlanReason[];
  /** The canvas under `auto` with `pillarbox`, when it differs. */
  pillarboxed?: string;
  frameRate: PackagingPlan["frameRate"];
  rateReason: PlanReason;
  /** What says the item is interlaced, when something does. */
  interlacedBy?: "header" | "detected";
};

const SOURCES: SourceCase[] = [
  {
    source: "640x480 progressive",
    item: programOf(video(640, 480)),
    canvas: "640x480",
    canvasReasons: [native("640x480")],
    pillarboxed: "854x480",
    frameRate: FILM,
    rateReason: NATIVE_FILM,
  },
  {
    source: "720x480 anamorphic 16:9",
    item: programOf(
      video(720, 480, { sampleAspectRatio: { num: 32, den: 27 } }),
    ),
    canvas: "854x480",
    canvasReasons: [native("720x480", "854x480")],
    frameRate: FILM,
    rateReason: NATIVE_FILM,
  },
  {
    source: "720x480 anamorphic 4:3",
    item: programOf(video(720, 480, { sampleAspectRatio: { num: 8, den: 9 } })),
    canvas: "640x480",
    canvasReasons: [native("720x480", "640x480")],
    pillarboxed: "854x480",
    frameRate: FILM,
    rateReason: NATIVE_FILM,
  },
  {
    source: "1280x720",
    item: programOf(video(1280, 720)),
    canvas: "1280x720",
    canvasReasons: [native("1280x720")],
    frameRate: FILM,
    rateReason: NATIVE_FILM,
  },
  {
    source: "1920x1080",
    item: programOf(video(1920, 1080)),
    canvas: "1920x1080",
    canvasReasons: [native("1920x1080")],
    frameRate: FILM,
    rateReason: NATIVE_FILM,
  },
  {
    source: "3840x2160 above the ceiling",
    item: programOf(video(3840, 2160)),
    canvas: "1920x1080",
    canvasReasons: [native("3840x2160"), { rule: "ceiling", ceiling: 1080 }],
    frameRate: FILM,
    rateReason: NATIVE_FILM,
  },
  {
    source: "1080i by its header",
    item: programOf(
      video(1920, 1080, { fieldOrder: "interlaced", frameRate: NTSC }),
    ),
    canvas: "1920x1080",
    canvasReasons: [native("1920x1080")],
    frameRate: NTSC,
    rateReason: { rule: "native_frame_rate", fps: "29.97" },
    interlacedBy: "header",
  },
  {
    source: "1080i by the scan's detection",
    item: programOf(
      video(1920, 1080, {
        fieldOrder: "interlaced",
        fieldOrderSource: "detected",
        frameRate: NTSC,
      }),
    ),
    canvas: "1920x1080",
    canvasReasons: [native("1920x1080")],
    frameRate: NTSC,
    rateReason: { rule: "native_frame_rate", fps: "29.97" },
    interlacedBy: "detected",
  },
  {
    source: "unknown facts",
    item: programSignalItem(),
    canvas: "1920x1080",
    canvasReasons: [{ rule: "unknown_facts", fallback: "default_canvas" }],
    frameRate: { num: 30, den: 1 },
    rateReason: { rule: "default_frame_rate", because: "unknown" },
  },
];

const DEINTERLACE_POLICIES = ["when_needed", "never", "always"] as const;

/** The deinterlace reason a policy gives a source, or none. */
const deinterlaceReasons = (
  policy: BroadcastProfile["deinterlace"],
  interlacedBy: SourceCase["interlacedBy"],
): PlanReason[] => {
  if (policy === "always") return [{ rule: "deinterlace", because: "always" }];
  return policy === "when_needed" && interlacedBy !== undefined
    ? [{ rule: "deinterlace", because: interlacedBy }]
    : [];
};

const MATRIX = SOURCES.flatMap((source) =>
  DEINTERLACE_POLICIES.flatMap((deinterlace) =>
    (["native", "pillarbox"] as const).map((narrowAspect) => ({
      ...source,
      deinterlace,
      narrowAspect,
    })),
  ),
);

describe("planPackaging over sources and policies", () => {
  it.each(MATRIX)(
    "airs $source at its own size with $deinterlace and $narrowAspect",
    ({ deinterlace, narrowAspect, ...source }) => {
      const widened =
        narrowAspect === "pillarbox" ? source.pillarboxed : undefined;
      const deinterlacing = deinterlaceReasons(
        deinterlace,
        source.interlacedBy,
      );

      const planned = plan(source.item, { deinterlace, narrowAspect });

      expect(sizeOf(planned)).toBe(widened ?? source.canvas);
      expect(planned).toMatchObject({
        frameRate: source.frameRate,
        deinterlace: deinterlacing.length > 0,
        video: { encoder: "libx264", preset: "medium", crf: 23 },
      });
      expect(planned.reasons).toEqual([
        ...source.canvasReasons,
        ...(widened === undefined ? [] : [PILLARBOX]),
        source.rateReason,
        ...deinterlacing,
        ...PROGRAM_DEFAULTS,
      ]);
    },
  );

  it.each(MATRIX)(
    "airs $source on the fixed canvas with $deinterlace and $narrowAspect",
    ({ item, interlacedBy, deinterlace, narrowAspect }) => {
      const deinterlacing = deinterlaceReasons(deinterlace, interlacedBy);

      expect(
        plan(item, { sizeMode: "fixed", deinterlace, narrowAspect }),
      ).toEqual({
        canvas: { width: 1920, height: 1080 },
        frameRate: { num: 30, den: 1 },
        crop: null,
        deinterlace: deinterlacing.length > 0,
        video: { encoder: "libx264", preset: "medium", crf: 23 },
        audio: STEREO,
        gainDb: 0,
        reasons: [
          { rule: "fixed_canvas" },
          { rule: "default_frame_rate", because: "fixed" },
          ...deinterlacing,
          ...PROGRAM_DEFAULTS,
        ],
      });
    },
  );
});

describe("planPackaging canvas", () => {
  it.each([
    [480, "854x480"],
    [720, "1280x720"],
    [1080, "1920x1080"],
    [1440, "2560x1440"],
    [2160, "3840x2160"],
  ] as const)("fixes a %i ceiling to a %s frame", (ceiling, size) => {
    expect(
      sizeOf(
        plan(
          programSignalItem(),
          { sizeMode: "fixed", ceiling },
          undefined,
          vaapiUpTo(2160),
        ),
      ),
    ).toBe(size);
  });

  it.each([
    ["1440 in software", 1440, SOFTWARE_ENCODER],
    ["2160 in software", 2160, SOFTWARE_ENCODER],
    ["1440 on a chip that manages 1080", 1440, vaapiUpTo(1080)],
    ["2160 on a chip that manages 1440", 2160, vaapiUpTo(1440)],
  ] as const)(
    "airs at 1080p when the ceiling is an unavailable %s",
    (_label, ceiling, encoder) => {
      const film = plan(
        programOf(video(3840, 2160)),
        { ceiling },
        undefined,
        encoder,
      );

      expect(sizeOf(film)).toBe("1920x1080");
      expect(film.reasons.slice(0, 3)).toEqual([
        { rule: "ceiling_unavailable", saved: ceiling },
        native("3840x2160"),
        { rule: "ceiling", ceiling: 1080 },
      ]);
    },
  );

  it("uses a ceiling the graphics chip keeps up with", () => {
    const film = plan(
      programOf(video(3840, 2160)),
      { ceiling: 1440 },
      undefined,
      vaapiUpTo(1440),
    );

    expect(sizeOf(film)).toBe("2560x1440");
    expect(film.reasons.slice(0, 2)).toEqual([
      native("3840x2160"),
      { rule: "ceiling", ceiling: 1440 },
    ]);
  });

  it("keeps a wide film's shape, with no bars drawn in", () => {
    const film = programOf(video(1920, 802));

    expect(plan(film, { narrowAspect: "pillarbox" })).toMatchObject({
      canvas: { width: 1920, height: 802 },
      reasons: [native("1920x802"), NATIVE_FILM, ...PROGRAM_DEFAULTS],
    });
  });

  it("limits a wide film by the frame's width, not only its height", () => {
    const planned = plan(programOf(video(1920, 802)), { ceiling: 720 });

    expect(sizeOf(planned)).toBe("1280x534");
    expect(planned.reasons).toContainEqual({ rule: "ceiling", ceiling: 720 });
  });

  it("scales a portrait video to the ceiling's height", () => {
    const portrait = programOf(video(1080, 1920));

    expect(plan(portrait)).toMatchObject({
      canvas: { width: 608, height: 1080 },
      reasons: [
        native("1080x1920"),
        { rule: "ceiling", ceiling: 1080 },
        NATIVE_FILM,
        ...PROGRAM_DEFAULTS,
      ],
    });
    expect(sizeOf(plan(portrait, { narrowAspect: "pillarbox" }))).toBe(
      "1920x1080",
    );
  });

  it("does not call a 16:9 DVD too large for a 480 ceiling", () => {
    const dvd = programOf(
      video(720, 480, { sampleAspectRatio: { num: 32, den: 27 } }),
    );

    expect(plan(dvd, { ceiling: 480 }).reasons).toEqual([
      native("720x480", "854x480"),
      NATIVE_FILM,
      ...PROGRAM_DEFAULTS,
    ]);
  });

  it("reads an unknown sample aspect ratio as square pixels", () => {
    expect(
      sizeOf(plan(programOf(video(720, 480, { sampleAspectRatio: null })))),
    ).toBe("720x480");
  });

  it("gives audio-only media the ceiling's frame, with nothing to deinterlace", () => {
    const song = programSignalItem({
      hasVideo: false,
      sourceFacts: { video: null, audio: { channels: 2, channelLayout: null } },
    });

    expect(plan(song, { ceiling: 720, deinterlace: "always" })).toEqual({
      canvas: { width: 1280, height: 720 },
      frameRate: { num: 30, den: 1 },
      crop: null,
      deinterlace: false,
      video: { encoder: "libx264", preset: "medium", crf: 23 },
      audio: STEREO,
      gainDb: 0,
      reasons: [
        { rule: "no_video" },
        { rule: "default_frame_rate", because: "unknown" },
        ...PROGRAM_DEFAULTS,
      ],
    });
  });

  it("treats a picture the scan could not read as unknown, not absent", () => {
    expect(
      plan(programSignalItem({ sourceFacts: { video: null, audio: null } }))
        .reasons,
    ).toContainEqual({ rule: "unknown_facts", fallback: "default_canvas" });
  });
});

describe("planPackaging frame rate", () => {
  it.each([
    ["9.99", { num: 999, den: 100 }, { num: 30, den: 1 }],
    ["10", { num: 10, den: 1 }, { num: 10, den: 1 }],
    ["60", { num: 60, den: 1 }, { num: 60, den: 1 }],
    ["120", { num: 120, den: 1 }, { num: 60, den: 1 }],
    ["119.88", { num: 120_000, den: 1_001 }, { num: 60_000, den: 1_001 }],
    ["an odd 75", { num: 75, den: 1 }, { num: 75, den: 2 }],
    ["240", { num: 240, den: 1 }, { num: 60, den: 1 }],
  ])("plans %s fps", (_label, frameRate, planned) => {
    expect(plan(programOf(video(1920, 1080, { frameRate }))).frameRate).toEqual(
      planned,
    );
  });

  it.each([
    [
      { num: 999, den: 100 },
      { rule: "default_frame_rate", because: "too_low" },
    ],
    [null, { rule: "default_frame_rate", because: "unknown" }],
    [
      { num: 120_000, den: 1_001 },
      { rule: "native_frame_rate", fps: "59.94" },
    ],
  ])("gives %j the reason %j", (frameRate, reason) => {
    expect(
      plan(programOf(video(1920, 1080, { frameRate }))).reasons,
    ).toContainEqual(reason);
  });
});

describe("planPackaging off-air time", () => {
  const cartoon = video(640, 480, {
    fieldOrder: "interlaced",
    frameRate: { num: 15, den: 1 },
  });

  it("takes the canvas and rate of the item before it, and nothing else", () => {
    const joined = planFirst(programOf(cartoon, 90_000));
    expect(joined).toMatchObject({
      deinterlace: true,
      video: { preset: "veryfast" },
    });

    expect(plan(offAir, { deinterlace: "always" }, joined)).toEqual({
      canvas: { width: 640, height: 480 },
      frameRate: { num: 15, den: 1 },
      crop: null,
      deinterlace: false,
      video: { encoder: "libx264", preset: "medium", crf: 23 },
      audio: STEREO,
      gainDb: 0,
      reasons: [{ rule: "previous_item" }, ...CARD_DEFAULTS],
    });
  });

  it("passes that canvas on to off-air time after it, but not to a program", () => {
    const first = plan(offAir, {}, plan(programOf(cartoon)));

    expect(sizeOf(plan(offAir, {}, first))).toBe("640x480");
    expect(sizeOf(plan(programOf(video(1280, 720)), {}, first))).toBe(
      "1280x720",
    );
  });

  it("keeps the canvas of an item aired before its ceiling became unavailable", () => {
    const before = plan(
      programOf(video(3840, 2160)),
      { ceiling: 1440 },
      undefined,
      vaapiUpTo(1440),
    );

    expect(plan(offAir, { ceiling: 1440 }, before)).toMatchObject({
      canvas: { width: 2560, height: 1440 },
      reasons: [{ rule: "previous_item" }, ...CARD_DEFAULTS],
    });
  });

  it("gets the ceiling's frame at 30 fps when it starts a session", () => {
    expect(planFirst(offAir, { ceiling: 720 })).toEqual({
      canvas: { width: 1280, height: 720 },
      frameRate: { num: 30, den: 1 },
      crop: null,
      deinterlace: false,
      video: { encoder: "libx264", preset: "medium", crf: 23 },
      audio: STEREO,
      gainDb: 0,
      reasons: [
        { rule: "no_video" },
        { rule: "default_frame_rate", because: "unknown" },
        ...CARD_DEFAULTS,
      ],
    });
  });
});

const NO_HINTS: SourceHints = {
  interlaced: null,
  shape: null,
  playSafe: false,
};

describe("planPackaging clips", () => {
  /** An interlaced 4:3 SD ad, at a rate no show below has. */
  const AD = video(720, 480, {
    sampleAspectRatio: { num: 8, den: 9 },
    fieldOrder: "interlaced",
    frameRate: NTSC,
  });

  const DVD = video(720, 480, { sampleAspectRatio: { num: 32, den: 27 } });
  const HD = video(1920, 1080);
  const WIDE_FILM = video(1920, 802);
  const UHD_FILM = video(3840, 1604, { frameRate: { num: 120, den: 1 } });

  type Known = Pick<ProgramSignalItem, "sourceFacts" | "sourceHints">;

  const known = (
    facts: VideoFacts | null,
    hints: Partial<SourceHints> | null = null,
  ): Known => ({
    sourceFacts: facts && { video: facts, audio: null },
    sourceHints: hints && { ...NO_HINTS, ...hints },
  });

  const clipIn = (
    show: Known,
    overrides: Partial<ProgramSignalItem> = {},
  ): SignalPlayoutItem =>
    programSignalItem({ ...known(AD), canvasSource: show, ...overrides });

  const frameOf = ({ canvas, frameRate }: PackagingPlan) => ({
    canvas,
    frameRate,
  });

  it("airs a 4:3 SD clip on its 1080p show's canvas and rate, encoded as itself", () => {
    expect(plan(clipIn(known(HD)))).toEqual({
      canvas: { width: 1920, height: 1080 },
      frameRate: FILM,
      crop: null,
      deinterlace: true,
      video: { encoder: "libx264", preset: "medium", crf: 23 },
      audio: STEREO,
      gainDb: 0,
      reasons: [
        { rule: "show_canvas" },
        { rule: "deinterlace", because: "header" },
        ...PROGRAM_DEFAULTS,
      ],
    });
  });

  it.each<[string, Known, Partial<BroadcastProfile>, string]>([
    ["a widescreen DVD", known(DVD), {}, "854x480"],
    ["a film under 720", known(WIDE_FILM), { ceiling: 720 }, "1280x534"],
    ["a wide 4K film at 120 fps", known(UHD_FILM), {}, "1920x802"],
    ["a show hinted 4:3", known(HD, { shape: "4:3" }), {}, "1440x1080"],
    ["a DVD hinted 4:3", known(DVD, { shape: "4:3" }), {}, "640x480"],
    ["a DVD on Play it safe", known(DVD, { playSafe: true }), {}, "1920x1080"],
    [
      "a 4:3 show given bars",
      known(video(640, 480)),
      { narrowAspect: "pillarbox" },
      "854x480",
    ],
    ["a fixed canvas", known(DVD), { sizeMode: "fixed" }, "1920x1080"],
    ["unknown facts", known(null), { ceiling: 720 }, "1280x720"],
  ])(
    "gives every clip the exact frame of %s, whatever its own",
    (_label, show, profile, size) => {
      const planned = plan(programSignalItem(show), profile);
      expect(sizeOf(planned)).toBe(size);
      const clips = [
        clipIn(show),
        clipIn(show, known(video(3840, 2160, { frameRate: null }))),
        clipIn(show, known(video(1080, 1920), { playSafe: true })),
        clipIn(show, known(HD, { shape: "4:3" })),
        clipIn(show, known(null)),
        clipIn(show, { ...known(null), hasVideo: false }),
      ];

      for (const clip of clips) {
        expect(frameOf(plan(clip, profile))).toEqual(frameOf(planned));
      }
    },
  );

  it("gives a clip the frame of a show with sound alone", () => {
    const song = {
      sourceFacts: { video: null, audio: null },
      sourceHints: null,
    };

    expect(frameOf(plan(clipIn(song)))).toEqual(
      frameOf(plan(programSignalItem({ ...song, hasVideo: false }))),
    );
  });

  it("limits a clip's canvas to what the encoder keeps up with, as its show's is", () => {
    const show = known(video(3840, 2160));

    for (const encoder of [SOFTWARE_ENCODER, vaapiUpTo(1440)]) {
      const planned = [programSignalItem(show), clipIn(show)].map((item) =>
        frameOf(plan(item, { ceiling: 1440 }, undefined, encoder)),
      );
      expect(planned[1]).toEqual(planned[0]);
    }
  });

  it("says why a clip retried in software airs smaller than its show", () => {
    const show = known(video(3840, 2160));
    const isEncoder = ({ rule }: PlanReason) => rule === "encoder";
    const reasonsOn = (encoder: CurrentEncoder) => {
      const { reasons } = plan(
        clipIn(show, known(video(640, 480))),
        { ceiling: 1440 },
        undefined,
        encoder,
      );
      return reasons.slice(0, reasons.findIndex(isEncoder));
    };

    expect(reasonsOn(vaapiUpTo(1440))).toEqual([{ rule: "show_canvas" }]);
    expect(reasonsOn({ hardware: null, because: "retry" })).toEqual([
      { rule: "ceiling_unavailable", saved: 1440 },
      { rule: "show_canvas" },
    ]);
  });

  it("follows its show, not the item before it, and a session it starts", () => {
    const show = known(video(1280, 720));
    const other = plan(programOf(video(640, 480)));

    expect(sizeOf(plan(clipIn(show), {}, other))).toBe("1280x720");
    expect(sizeOf(planFirst(clipIn(show)))).toBe("1280x720");
  });

  it("applies the clip's own hints to its picture, not to the canvas", () => {
    const show = known(video(1280, 720), { interlaced: true, shape: "4:3" });
    const clip = clipIn(show, known(video(640, 480), { shape: "16:9" }));

    expect(plan(clip)).toMatchObject({
      canvas: { width: 960, height: 720 },
      crop: { width: 640, height: 360 },
      deinterlace: false,
      reasons: [
        { rule: "hint", hint: "shape" },
        { rule: "show_canvas" },
        ...PROGRAM_DEFAULTS,
      ],
    });
  });

  it("passes the show's canvas on to a card that follows or covers a clip", () => {
    const clip = plan(clipIn(known(video(1280, 720))));

    expect(frameOf(plan(offAir, {}, clip))).toEqual({
      canvas: { width: 1280, height: 720 },
      frameRate: FILM,
    });
  });
});

describe("planPackaging source hints", () => {
  const SHAPE: PlanReason = { rule: "hint", hint: "shape" };
  const PLAY_SAFE: PlanReason = { rule: "hint", hint: "play_safe" };

  /** A program whose owner gave these hints; null facts are unknown. */
  const hinted = (
    facts: VideoFacts | null,
    hints: Partial<SourceHints>,
  ): SignalPlayoutItem =>
    programSignalItem({
      sourceFacts: facts && { video: facts, audio: null },
      sourceHints: { ...NO_HINTS, ...hints },
    });

  it.each([
    {
      source: "a 1080p file",
      facts: video(1920, 1080),
      shape: "4:3",
      crop: { width: 1440, height: 1080 },
      canvasReasons: [SHAPE, native("1920x1080", "1440x1080")],
    },
    {
      // 640 of 853 columns on screen are 540 of the 720 stored.
      source: "an anamorphic 16:9 DVD",
      facts: video(720, 480, { sampleAspectRatio: { num: 32, den: 27 } }),
      shape: "4:3",
      crop: { width: 540, height: 480 },
      canvasReasons: [SHAPE, native("720x480", "640x480")],
    },
    {
      source: "a letterboxed 640x480 file",
      facts: video(640, 480),
      shape: "16:9",
      crop: { width: 640, height: 360 },
      canvasReasons: [SHAPE, native("640x480", "640x360")],
    },
    {
      source: "a letterboxed anamorphic PAL DVD",
      facts: video(720, 576, { sampleAspectRatio: { num: 16, den: 15 } }),
      shape: "16:9",
      crop: { width: 720, height: 432 },
      canvasReasons: [SHAPE, native("720x576", "768x432")],
    },
    {
      source: "a frame with odd sides",
      facts: video(1921, 1081),
      shape: "4:3",
      crop: { width: 1442, height: 1080 },
      canvasReasons: [SHAPE, native("1921x1081", "1442x1080")],
    },
    {
      source: "a 4K file, limited after the crop",
      facts: video(3840, 2160),
      shape: "4:3",
      crop: { width: 2880, height: 2160 },
      canvasReasons: [
        SHAPE,
        native("3840x2160", "2880x2160"),
        { rule: "ceiling", ceiling: 1080 },
      ],
    },
  ] as const)(
    "crops $source to $shape and sizes the canvas to what is left",
    ({ facts, shape, crop, canvasReasons }) => {
      const planned = plan(hinted(facts, { shape }));

      expect(planned.crop).toEqual(crop);
      expect(planned.reasons).toEqual([
        ...canvasReasons,
        NATIVE_FILM,
        ...PROGRAM_DEFAULTS,
      ]);
    },
  );

  it.each([
    ["4:3 at 640x480", video(640, 480), "4:3"],
    [
      "4:3 on an anamorphic DVD",
      video(720, 480, { sampleAspectRatio: { num: 8, den: 9 } }),
      "4:3",
    ],
    ["4:3 on a portrait video", video(1080, 1920), "4:3"],
    ["16:9 at 1920x1080", video(1920, 1080), "16:9"],
    ["16:9 at 854x480, a rounding away", video(854, 480), "16:9"],
    ["16:9 on a wide film", video(1920, 802), "16:9"],
    ["4:3 with unknown facts", null, "4:3"],
    ["16:9 with unknown facts", null, "16:9"],
  ] as const)("does not crop %s", (_label, facts, shape) => {
    expect(plan(hinted(facts, { shape }))).toEqual(plan(hinted(facts, {})));
  });

  it("crops on a fixed canvas too, which the picture then fills", () => {
    expect(
      plan(hinted(video(640, 480), { shape: "16:9" }), { sizeMode: "fixed" }),
    ).toMatchObject({
      canvas: { width: 1920, height: 1080 },
      crop: { width: 640, height: 360 },
      reasons: [
        SHAPE,
        { rule: "fixed_canvas" },
        { rule: "default_frame_rate", because: "fixed" },
        ...PROGRAM_DEFAULTS,
      ],
    });
  });

  const BY_HINT: PlanReason = { rule: "deinterlace", because: "hint" };
  const BY_POLICY: PlanReason = { rule: "deinterlace", because: "always" };
  const PROGRESSIVE: PlanReason = { rule: "hint", hint: "progressive" };
  const PROGRESSIVE_FILE = video(1920, 1080);
  const INTERLACED_FILE = video(1920, 1080, { fieldOrder: "interlaced" });

  it.each([
    [true, "when_needed", "progressive", PROGRESSIVE_FILE, true, [BY_HINT]],
    [true, "when_needed", "interlaced", INTERLACED_FILE, true, [BY_HINT]],
    [true, "when_needed", "unknown", null, true, [BY_HINT]],
    [true, "never", "interlaced", INTERLACED_FILE, false, []],
    [true, "always", "progressive", PROGRESSIVE_FILE, true, [BY_POLICY]],
    [false, "when_needed", "interlaced", INTERLACED_FILE, false, [PROGRESSIVE]],
    [false, "when_needed", "progressive", PROGRESSIVE_FILE, false, []],
    [false, "when_needed", "unknown", null, false, []],
    [false, "never", "interlaced", INTERLACED_FILE, false, []],
    [false, "always", "progressive", PROGRESSIVE_FILE, false, [PROGRESSIVE]],
    [false, "always", "unknown", null, false, [PROGRESSIVE]],
  ] as const)(
    "with interlaced hinted %s under %s, plans a file of %s field order",
    (interlaced, deinterlace, _label, facts, deinterlaced, reasons) => {
      const planned = plan(hinted(facts, { interlaced }), { deinterlace });

      expect(planned.deinterlace).toBe(deinterlaced);
      expect(
        planned.reasons.filter(
          ({ rule }) => rule === "hint" || rule === "deinterlace",
        ),
      ).toEqual(reasons);
    },
  );

  it.each(
    DEINTERLACE_POLICIES.flatMap((deinterlace) =>
      [INTERLACED_FILE, null].map((facts) => ({ deinterlace, facts })),
    ),
  )(
    "plays it safe on the fixed canvas under $deinterlace, over every other hint",
    ({ deinterlace, facts }) => {
      const item = hinted(facts, {
        playSafe: true,
        shape: "4:3",
        interlaced: true,
      });

      expect(plan(item, { deinterlace, ceiling: 720 })).toEqual({
        canvas: { width: 1280, height: 720 },
        frameRate: { num: 30, den: 1 },
        crop: null,
        deinterlace: false,
        video: { encoder: "libx264", preset: "medium", crf: 23 },
        audio: STEREO,
        gainDb: 0,
        reasons: [
          PLAY_SAFE,
          { rule: "fixed_canvas" },
          { rule: "default_frame_rate", because: "fixed" },
          ...PROGRAM_DEFAULTS,
        ],
      });
    },
  );

  it("applies a shape and an interlacing hint together", () => {
    const item = hinted(video(1920, 1080), { shape: "4:3", interlaced: true });

    expect(plan(item)).toMatchObject({
      canvas: { width: 1440, height: 1080 },
      crop: { width: 1440, height: 1080 },
      deinterlace: true,
      reasons: [
        SHAPE,
        native("1920x1080", "1440x1080"),
        NATIVE_FILM,
        BY_HINT,
        ...PROGRAM_DEFAULTS,
      ],
    });
  });

  it("gives off-air time the cropped canvas of the item before it, with no crop", () => {
    const before = plan(hinted(video(1920, 1080), { shape: "4:3" }));

    expect(plan(offAir, {}, before)).toMatchObject({
      canvas: { width: 1440, height: 1080 },
      crop: null,
    });
  });
});

describe("planPackaging sound", () => {
  const withAudio = (channels: number, channelLayout: string) =>
    programSignalItem({
      sourceFacts: {
        video: video(1920, 1080),
        audio: { channels, channelLayout },
      },
    });

  it.each([
    ["a mono program", withAudio(1, "mono")],
    ["a stereo program", withAudio(2, "stereo")],
    ["a 5.1 program", withAudio(6, "5.1(side)")],
    ["a 7.1 program", withAudio(8, "7.1")],
    ["a program with unknown facts", programSignalItem()],
    ["a program with no sound", programSignalItem({ hasAudio: false })],
    [
      "a program that plays it safe",
      programSignalItem({
        sourceHints: { interlaced: null, shape: null, playSafe: true },
      }),
    ],
    ["off_air", offAir],
  ])("gives %s the channel's layout, never its own", (_label, item) => {
    const stereo = plan(item);
    const surround = plan(item, { sound: "surround" });

    expect(stereo.audio).toEqual(STEREO);
    expect(stereo.reasons.at(-1)).toEqual({ rule: "sound", layout: "stereo" });
    expect(surround).toEqual({
      ...stereo,
      audio: { codec: "aac", channels: 6, bitrate: "384k" },
      reasons: [
        ...stereo.reasons.slice(0, -1),
        { rule: "sound", layout: "5.1" },
      ],
    });
  });
});
