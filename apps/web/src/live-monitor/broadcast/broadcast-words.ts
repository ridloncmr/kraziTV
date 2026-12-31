import type {
  BroadcastFacts,
  BroadcastState,
  ItemFailure,
} from "../../http/contracts/broadcast.js";
import {
  channelWords,
  codecName,
  fieldOrderWords,
  frameRateWords,
  frameSize,
  joinKnown,
} from "../../source-facts/source-fact-words.js";
import { CHIP_STOPPED, planReasonWords } from "./plan-reason-words.js";

// Each encoder's number for the Broadcast tab's quality and effort choices,
// read back from the plan because the channel may have been saved differently
// since it started. The browser suite checks them against kraziMorph.
const QUALITY_NAMES = {
  libx264: { 20: "Sharper", 23: "Normal", 26: "Lighter" },
  h264_vaapi: { 18: "Sharper", 21: "Normal", 24: "Lighter" },
  h264_nvenc: { 20: "Sharper", 23: "Normal", 26: "Lighter" },
} as const;
const EFFORT_NAMES: Record<string, string> = {
  veryfast: "Low",
  medium: "Medium",
  slow: "High",
  slower: "Highest",
  p2: "Low",
  p4: "Medium",
  p6: "High",
  p7: "Highest",
};

/**
 * Describes the airing file on one line, or null for the off-air card, which
 * has no file. Unlike Media details it names the picture's shape and leaves
 * out its bit depth.
 */
export function sourceWords(item: BroadcastState["item"]): string | null {
  if (item.type === "off_air") return null;
  if (item.sourceFacts === null) return "Rescan to read file details";
  const { video, audio } = item.sourceFacts;
  return (
    joinKnown([
      ...(video
        ? [
            [frameSize(video), shapeName(video)].filter(Boolean).join(" "),
            video.frameRate && frameRateWords(video.frameRate),
            codecName(video.codec),
            fieldOrderWords(video),
          ]
        : []),
      audio && channelWords(audio),
    ]) || "Could not be read"
  );
}

/** Names the two shapes owners know, allowing for files a few pixels off either. */
function shapeName({
  width,
  height,
  sampleAspectRatio,
}: NonNullable<BroadcastFacts["video"]>): string | null {
  const { num, den } = sampleAspectRatio ?? { num: 1, den: 1 };
  const shown = (width * num) / (height * den);
  /** Whether the picture is within 3% of a shape. */
  const near = (shape: number) => Math.abs(shown / shape - 1) < 0.03;
  if (near(4 / 3)) return "4:3";
  return near(16 / 9) ? "16:9" : null;
}

/** Describes what goes out on one line, leaving out Effort on a chip that has none. */
export function sendingWords({ plan, standIn }: BroadcastState): string {
  if (standIn) return "Showing the Programming offline card";
  const { canvas, frameRate, video } = plan;
  const quality = qualityName(video);
  const effort = "preset" in video ? EFFORT_NAMES[video.preset] : undefined;
  return joinKnown([
    `${canvas.width}x${canvas.height}`,
    frameRateWords(frameRate),
    `H.264 on the ${video.encoder === "libx264" ? "processor" : "graphics chip"}`,
    quality ? `${quality} quality` : null,
    effort ? `${effort} effort` : null,
  ]);
}

/** The Broadcast tab's name for the quality a plan encodes at. */
function qualityName(
  video: BroadcastState["plan"]["video"],
): string | undefined {
  const names: Record<number, string> = QUALITY_NAMES[video.encoder];
  if (video.encoder === "libx264") return names[video.crf];
  return names[video.encoder === "h264_vaapi" ? video.qp : video.cq];
}

/**
 * Says why the broadcast is what it is. While a stand-in airs that is why its
 * item could not, since the plan is only the card's. A card never has an
 * encoder reason, so a chip that stopped is said beside it.
 */
export function becauseWords(broadcast: BroadcastState): string[] {
  const { item, standIn, encoder } = broadcast;
  const words = standIn ? [failureWords(standIn)] : planReasonWords(broadcast);
  const isCard = standIn !== null || item.type === "off_air";
  const chipStopped = encoder.disabledAfterFailure && encoder.choice === "auto";
  return isCard && chipStopped ? [...words, CHIP_STOPPED] : words;
}

const COULD_NOT_PLAY =
  "The file could not be played. It may be missing or damaged; check the Media Library.";

/**
 * One sentence for every failure a stand-in can cover; one missing here fails
 * the typecheck. Each blames the file, because it may be a clip's and not the
 * program's.
 */
const FAILURE_WORDS: Record<
  ItemFailure["code"] | NonNullable<ItemFailure["reason"]>,
  string
> = {
  media_unavailable:
    "The file is missing or can't be opened. Check the Media Library.",
  packaging_start_failed: COULD_NOT_PLAY,
  packaging_failed: COULD_NOT_PLAY,
  item_readiness_timeout: "The file took too long to start.",
  output_stalled: "The file stopped partway through.",
  premature_exit: "The file ended before it could start.",
};

/** Words the failure the log names; one a newer server gives stays plain. */
function failureWords({ code, reason }: ItemFailure): string {
  return FAILURE_WORDS[reason ?? code] ?? COULD_NOT_PLAY;
}
