import type {
  CanvasSource,
  SourceFacts,
  SourceHints,
} from "../playout/contracts.js";
import type { SignalPlayoutItem } from "../signal-packager/contracts.js";
import type { CurrentEncoder } from "../video-encoder/contracts.js";
import type {
  BroadcastProfile,
  Decision,
  PackagingPlan,
  PlanReason,
} from "./contracts.js";
import { nearestEven } from "./nearest-even.js";
import { planStationBug } from "./plan-station-bug.js";
import { planVideo } from "./plan-video.js";
import { planVolume } from "./plan-volume.js";

type Canvas = PackagingPlan["canvas"];
type Crop = PackagingPlan["crop"];
type FrameRate = PackagingPlan["frameRate"];
type Frame = { canvas: Canvas; frameRate: FrameRate };
type VideoFacts = NonNullable<SourceFacts["video"]>;

const DEFAULT_FRAME_RATE: FrameRate = { num: 30, den: 1 };
// A slower average rate is a slideshow or a misread file, and would give
// players a keyframe every few frames.
const MIN_FRAME_RATE = 10;
const MAX_FRAME_RATE = 60;

// The largest ceiling software keeps up with, and what airs in place of a
// larger one that is unavailable.
const FALLBACK_CEILING = 1080;

/**
 * Resolves a channel's broadcast profile and one item's source facts into how
 * the item is encoded. Pure, so the same inputs always air the same way, and
 * the reasons say which setting or fact decided each part.
 */
export function planPackaging(
  item: SignalPlayoutItem,
  context: {
    profile: BroadcastProfile;
    /** What programs encode with at the moment of planning. */
    encoder: CurrentEncoder;
    /** Whether this is the session's first process, which a tune waits on. */
    startsSession: boolean;
    /** The plan of the item before this one; undefined for a session's first. */
    previous: PackagingPlan | undefined;
  },
): PackagingPlan {
  const { encoder, startsSession, previous } = context;
  const safe = applyPlaySafe(item, context.profile);
  const { profile, hints } = safe.value;
  const crop = planCrop(item, hints);
  const frame =
    item.kind === "program" && item.canvasSource !== null
      ? planShowFrame(item, item.canvasSource, context)
      : planFrame(item, profile, encoder, previous, crop.value);
  const deinterlace = planDeinterlace(item, profile, hints);
  const stationBug = planStationBug(item, frame.value.canvas);
  const video = planVideo(item, profile, encoder, startsSession);
  const volume = planVolume(item);
  const audio = planAudio(profile);
  return {
    ...frame.value,
    crop: crop.value,
    deinterlace: deinterlace.value,
    ...(stationBug.value && { stationBug: stationBug.value }),
    video: video.value,
    audio: audio.value,
    gainDb: volume.value,
    reasons: [
      ...safe.reasons,
      ...crop.reasons,
      ...frame.reasons,
      ...deinterlace.reasons,
      ...stationBug.reasons,
      ...video.reasons,
      ...volume.reasons,
      ...audio.reasons,
    ],
  };
}

/**
 * Reads the item's hints, turning **Play it safe** into the fixed profile with
 * no deinterlacing and no other hint, so every later rule plans the file as
 * 1.0 packaged it.
 */
function applyPlaySafe(
  item: SignalPlayoutItem,
  profile: BroadcastProfile,
): Decision<{ profile: BroadcastProfile; hints: SourceHints | null }> {
  const hints = item.kind === "program" ? item.sourceHints : null;
  return hints?.playSafe
    ? {
        value: {
          profile: { ...profile, sizeMode: "fixed", deinterlace: "never" },
          hints: null,
        },
        reasons: [{ rule: "hint", hint: "play_safe" }],
      }
    : { value: { profile, hints }, reasons: [] };
}

/**
 * Works out the picture inside baked-in bars from the hinted shape, cutting
 * only the sides of a wider file or the top and bottom of a taller one. Shapes
 * are compared as displayed but cut in stored pixels, which an anamorphic file
 * makes differ.
 */
function planCrop(
  item: SignalPlayoutItem,
  hints: SourceHints | null,
): Decision<Crop> {
  const video = videoFacts(item);
  const shape = hints?.shape ?? null;
  if (video === null || shape === null) return { value: null, reasons: [] };
  const { width, height } = video;
  const { num, den } = video.sampleAspectRatio ?? { num: 1, den: 1 };
  const whole = { width: evenWithin(width), height: evenWithin(height) };
  const crop =
    shape === "4:3"
      ? { ...whole, width: nearestEven((height * 4 * den) / (3 * num)) }
      : { ...whole, height: nearestEven((width * 9 * num) / (16 * den)) };
  // Neither side is smaller for a file already at or past the hinted shape.
  return crop.width < whole.width || crop.height < whole.height
    ? { value: crop, reasons: [{ rule: "hint", hint: "shape" }] }
    : { value: null, reasons: [] };
}

/**
 * Picks the canvas and frame rate. Off-air time has no picture of its own, so
 * it takes both from the plan before it, and the player sees no change until
 * the next program.
 */
function planFrame(
  item: SignalPlayoutItem,
  profile: BroadcastProfile,
  encoder: CurrentEncoder,
  previous: PackagingPlan | undefined,
  crop: Crop,
): Decision<Frame> {
  if (item.kind === "off_air" && previous !== undefined) {
    const { canvas, frameRate } = previous;
    return {
      value: { canvas, frameRate },
      reasons: [{ rule: "previous_item" }],
    };
  }
  const ceiling = planCeiling(profile, encoder);
  const canvas = planCanvas(item, { ...profile, ceiling: ceiling.value }, crop);
  const frameRate = planFrameRate(item, profile);
  return {
    value: { canvas: canvas.value, frameRate: frameRate.value },
    reasons: [...ceiling.reasons, ...canvas.reasons, ...frameRate.reasons],
  };
}

/**
 * Gives a clip the frame its show gets, by planning the show again with the
 * same rules, so not even a rounding step changes the picture at the splice.
 * It is planned for the encoder of now, so with a ceiling above 1080 one that
 * changed while the show aired does change the size.
 * The clip's own hints say nothing about that frame. The show counts as having
 * a picture whatever the clip has: one without has no facts either, and unknown
 * facts give the same frame.
 */
function planShowFrame(
  clip: Extract<SignalPlayoutItem, { kind: "program" }>,
  canvasSource: CanvasSource,
  { profile, encoder }: { profile: BroadcastProfile; encoder: CurrentEncoder },
): Decision<Frame> {
  const show = { ...clip, ...canvasSource, hasVideo: true };
  const safe = applyPlaySafe(show, profile).value;
  const crop = planCrop(show, safe.hints).value;
  const frame = planFrame(show, safe.profile, encoder, undefined, crop);
  return {
    value: frame.value,
    reasons: [
      // The show's other reasons speak of its file. This one is the channel's,
      // and explains a software retry smaller than the show it is in.
      ...frame.reasons.filter(({ rule }) => rule === "ceiling_unavailable"),
      { rule: "show_canvas" },
    ],
  };
}

/**
 * Lowers a saved ceiling the encoder cannot keep up with now, such as one
 * chosen for a graphics chip that is gone. The saved one is reported even when
 * the item is small enough not to need it.
 */
function planCeiling(
  { ceiling }: BroadcastProfile,
  encoder: CurrentEncoder,
): Decision<BroadcastProfile["ceiling"]> {
  const largest =
    encoder.hardware === null ? FALLBACK_CEILING : encoder.maxCeiling;
  return ceiling > largest
    ? {
        value: FALLBACK_CEILING,
        reasons: [{ rule: "ceiling_unavailable", saved: ceiling }],
      }
    : { value: ceiling, reasons: [] };
}

/**
 * Picks the frame the item airs in: its own, or the ceiling's when the owner
 * asked for one size or there is no picture size to follow.
 */
function planCanvas(
  item: SignalPlayoutItem,
  profile: BroadcastProfile,
  crop: Crop,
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
    : planNativeCanvas(video, profile, ceilingFrame, crop);
}

/**
 * Works out the display size, in square pixels, of what is left after any
 * crop, scales it down to fit the ceiling's frame, then widens it when the
 * owner wants bars drawn in.
 */
function planNativeCanvas(
  stored: VideoFacts,
  { ceiling, narrowAspect }: BroadcastProfile,
  ceilingFrame: Canvas,
  crop: Crop,
): Decision<Canvas> {
  const { sampleAspectRatio } = stored;
  const { width, height } = crop ?? stored;
  const displayWidth =
    sampleAspectRatio === null
      ? width
      : (width * sampleAspectRatio.num) / sampleAspectRatio.den;
  const display = evenCanvas(displayWidth, height);
  const reasons: PlanReason[] = [
    {
      rule: "native_canvas",
      from: `${stored.width}x${stored.height}`,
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
 * Decides whether to join the item's fields. The owner's word about this file
 * replaces its field order, and a file called progressive is left alone even
 * when the channel fixes everything.
 */
function planDeinterlace(
  item: SignalPlayoutItem,
  profile: BroadcastProfile,
  hints: SourceHints | null,
): Decision<boolean> {
  const why = whyDeinterlace(item, profile, hints?.interlaced === true);
  if (why === undefined) return { value: false, reasons: [] };
  return hints?.interlaced === false
    ? { value: false, reasons: [{ rule: "hint", hint: "progressive" }] }
    : { value: true, reasons: [why] };
}

/**
 * Says why the item needs deinterlacing before any progressive hint, or
 * undefined to leave it alone. A generated picture has no fields to join,
 * whatever the policy.
 */
function whyDeinterlace(
  item: SignalPlayoutItem,
  { deinterlace }: BroadcastProfile,
  hintedInterlaced: boolean,
): PlanReason | undefined {
  if (deinterlace === "never" || !hasPicture(item)) return undefined;
  if (deinterlace === "always") {
    return { rule: "deinterlace", because: "always" };
  }
  if (hintedInterlaced) return { rule: "deinterlace", because: "hint" };
  const video = videoFacts(item);
  if (video?.fieldOrder !== "interlaced") return undefined;
  return {
    rule: "deinterlace",
    because: video.fieldOrderSource === "detected" ? "detected" : "header",
  };
}

/**
 * Picks the session's one audio layout from the channel alone, never the item,
 * because a viewer's decoder may not follow a layout that changes at a splice.
 */
function planAudio({
  sound,
}: BroadcastProfile): Decision<PackagingPlan["audio"]> {
  return sound === "surround"
    ? {
        value: { codec: "aac", channels: 6, bitrate: "384k" },
        reasons: [{ rule: "sound", layout: "5.1" }],
      }
    : {
        value: { codec: "aac", channels: 2, bitrate: "128k" },
        reasons: [{ rule: "sound", layout: "stereo" }],
      };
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

/** The largest even length inside a stored one, so a crop never outgrows the frame. */
function evenWithin(length: number): number {
  return length - (length % 2);
}
