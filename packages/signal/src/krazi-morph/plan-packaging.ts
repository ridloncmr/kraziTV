import { sessionBacklogMs } from "../ffmpeg/packaging/arguments/ffmpeg-arguments.js";
import type { SourceFacts } from "../playout/contracts.js";
import type { SignalPlayoutItem } from "../signal-packager/contracts.js";
import type {
  BroadcastProfile,
  PackagingPlan,
  PlanReason,
} from "./contracts.js";

type Canvas = PackagingPlan["canvas"];
type FrameRate = PackagingPlan["frameRate"];
type VideoFacts = NonNullable<SourceFacts["video"]>;

/** One rule's answer, with the reasons it adds to the plan. */
type Decision<Value> = { value: Value; reasons: PlanReason[] };

const DEFAULT_FRAME_RATE: FrameRate = { num: 30, den: 1 };
// A slower average rate is a slideshow or a misread file, and would give
// players a keyframe every few frames.
const MIN_FRAME_RATE = 10;
const MAX_FRAME_RATE = 60;

// x264's constant-rate factor and preset for each choice on the Broadcast
// tab. The middle ones are x264's own defaults.
const CRF = { better: 20, normal: 23, smaller: 26 } as const;
const PRESET = {
  low: "veryfast",
  medium: "medium",
  high: "slow",
  highest: "slower",
} as const;

/**
 * Resolves a channel's broadcast profile and one item's source facts into how
 * the item is encoded. Pure, so the same inputs always air the same way, and
 * the reasons say which setting or fact decided each part.
 */
export function planPackaging(
  item: SignalPlayoutItem,
  context: {
    profile: BroadcastProfile;
    /** Whether this is the session's first process, which a tune waits on. */
    startsSession: boolean;
    /** The plan of the item before this one; undefined for a session's first. */
    previous: PackagingPlan | undefined;
  },
): PackagingPlan {
  const { profile, startsSession, previous } = context;
  const frame = planFrame(item, profile, previous);
  const deinterlaceReason = whyDeinterlace(item, profile);
  const crf = CRF[profile.quality];
  const speed = planPreset(item, profile, startsSession);
  return {
    ...frame.value,
    deinterlace: deinterlaceReason !== undefined,
    video: { encoder: "libx264", preset: speed.value, crf },
    reasons: [
      ...frame.reasons,
      ...(deinterlaceReason === undefined ? [] : [deinterlaceReason]),
      { rule: "quality", crf },
      ...speed.reasons,
    ],
  };
}

/**
 * Picks the canvas and frame rate. Filler has no picture of its own, so it
 * takes both from the plan before it, and the player sees no change until the
 * next program.
 */
function planFrame(
  item: SignalPlayoutItem,
  profile: BroadcastProfile,
  previous: PackagingPlan | undefined,
): Decision<{ canvas: Canvas; frameRate: FrameRate }> {
  if (item.kind === "filler" && previous !== undefined) {
    const { canvas, frameRate } = previous;
    return {
      value: { canvas, frameRate },
      reasons: [{ rule: "previous_item" }],
    };
  }
  const canvas = planCanvas(item, profile);
  const frameRate = planFrameRate(item, profile);
  return {
    value: { canvas: canvas.value, frameRate: frameRate.value },
    reasons: [...canvas.reasons, ...frameRate.reasons],
  };
}

/**
 * Picks the frame the item airs in: its own, or the ceiling's when the owner
 * asked for one size or there is no picture size to follow.
 */
function planCanvas(
  item: SignalPlayoutItem,
  profile: BroadcastProfile,
): Decision<Canvas> {
  const ceilingFrame = widescreenFrame(profile.ceiling);
  if (profile.sizeMode === "fixed") {
    return { value: ceilingFrame, reasons: [{ rule: "fixed_canvas" }] };
  }
  if (!hasPicture(item)) {
    return { value: ceilingFrame, reasons: [{ rule: "no_video" }] };
  }
  const video = videoFacts(item);
  return video === null
    ? {
        value: ceilingFrame,
        reasons: [{ rule: "unknown_facts", fallback: "default_canvas" }],
      }
    : planNativeCanvas(video, profile, ceilingFrame);
}

/**
 * Works out the item's display size in square pixels, scales it down to fit
 * the ceiling's frame, then widens it when the owner wants bars drawn in.
 */
function planNativeCanvas(
  { width, height, sampleAspectRatio }: VideoFacts,
  { ceiling, narrowAspect }: BroadcastProfile,
  ceilingFrame: Canvas,
): Decision<Canvas> {
  const displayWidth =
    sampleAspectRatio === null
      ? width
      : (width * sampleAspectRatio.num) / sampleAspectRatio.den;
  const display = evenCanvas(displayWidth, height);
  const reasons: PlanReason[] = [
    {
      rule: "native_canvas",
      from: `${width}x${height}`,
      to: `${display.width}x${display.height}`,
    },
  ];

  let canvas = display;
  // Compared after rounding, so a 16:9 DVD's 853.33 fits the 854 of a 480
  // ceiling, but scaled from the exact size, so rounding happens once.
  if (
    display.width > ceilingFrame.width ||
    display.height > ceilingFrame.height
  ) {
    const scale = Math.min(
      ceilingFrame.width / displayWidth,
      ceilingFrame.height / height,
    );
    canvas = evenCanvas(displayWidth * scale, height * scale);
    reasons.push({ rule: "ceiling", ceiling });
  }

  const widened = widescreenFrame(canvas.height);
  if (narrowAspect === "pillarbox" && widened.width > canvas.width) {
    canvas = widened;
    reasons.push({ rule: "pillarbox" });
  }
  return { value: canvas, reasons };
}

/**
 * Keeps the item's own frame rate so no frame is repeated, halving one too
 * fast to broadcast so that every frame kept is evenly spaced.
 */
function planFrameRate(
  item: SignalPlayoutItem,
  { sizeMode }: BroadcastProfile,
): Decision<FrameRate> {
  if (sizeMode === "fixed") return defaultFrameRate("fixed");
  const source = videoFacts(item)?.frameRate ?? null;
  if (source === null) return defaultFrameRate("unknown");
  let { num, den } = source;
  if (num < MIN_FRAME_RATE * den) return defaultFrameRate("too_low");
  while (num > MAX_FRAME_RATE * den) {
    if (num % 2 === 0) num /= 2;
    else den *= 2;
  }
  return {
    value: { num, den },
    reasons: [
      { rule: "native_frame_rate", fps: `${Number((num / den).toFixed(3))}` },
    ],
  };
}

/** Falls back to the rate every item aired at before source facts. */
function defaultFrameRate(
  because: "fixed" | "unknown" | "too_low",
): Decision<FrameRate> {
  return {
    value: DEFAULT_FRAME_RATE,
    reasons: [{ rule: "default_frame_rate", because }],
  };
}

/**
 * Says why the item is deinterlaced, or undefined to leave it alone. A
 * generated picture has no fields to join, whatever the policy.
 */
function whyDeinterlace(
  item: SignalPlayoutItem,
  { deinterlace }: BroadcastProfile,
): PlanReason | undefined {
  if (deinterlace === "never" || !hasPicture(item)) return undefined;
  if (deinterlace === "always") {
    return { rule: "deinterlace", because: "always" };
  }
  const video = videoFacts(item);
  if (video?.fieldOrder !== "interlaced") return undefined;
  return {
    rule: "deinterlace",
    because: video.fieldOrderSource === "detected" ? "detected" : "header",
  };
}

/**
 * Picks the x264 preset. A session's first process that bursts the join
 * backlog takes the fastest, because a viewer's tune waits on it (ADR 0018).
 */
function planPreset(
  item: SignalPlayoutItem,
  { effort }: BroadcastProfile,
  startsSession: boolean,
): Decision<string> {
  if (startsSession && sessionBacklogMs(item) > 0) {
    return {
      value: "veryfast",
      reasons: [{ rule: "startup", preset: "veryfast" }],
    };
  }
  const preset = PRESET[effort];
  return { value: preset, reasons: [{ rule: "effort", preset }] };
}

/** Whether the item has a picture of its own, rather than a generated one. */
function hasPicture(item: SignalPlayoutItem): boolean {
  return item.kind === "program" && item.hasVideo;
}

/** The facts about the item's picture, or null when it has none or they are unknown. */
function videoFacts(item: SignalPlayoutItem): VideoFacts | null {
  return item.kind === "program" ? (item.sourceFacts?.video ?? null) : null;
}

/** The 16:9 frame of a height. */
function widescreenFrame(height: number): Canvas {
  return evenCanvas((height * 16) / 9, height);
}

/** Rounds to the nearest even size, which H.264's 4:2:0 color needs. */
function evenCanvas(width: number, height: number): Canvas {
  return { width: nearestEven(width), height: nearestEven(height) };
}

/** Never rounds a sliver down to nothing. */
function nearestEven(value: number): number {
  return Math.max(2, 2 * Math.round(value / 2));
}
