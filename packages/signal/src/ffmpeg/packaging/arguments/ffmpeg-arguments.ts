import {
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
} from "@krazitv/process";

import { SignalError } from "../../../errors.js";
import { JOIN_BACKLOG_MS } from "../../join-backlog.js";
import { VIDEO_PID } from "../../mpeg-ts/mpeg-ts-packet-run.js";
import type { PackagingPlan } from "../../../krazi-morph/contracts.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";

const BLACK_TAIL_VIDEO_FILTER = "tpad=stop_mode=add:stop=-1:color=black";

const SILENT_AUDIO_SOURCE = "anullsrc=channel_layout=stereo:sample_rate=48000";

// A card's text is this fraction of the canvas width, so the whole message
// fits at every size: 64 pixels at 1920.
const CARD_TEXT_FRACTION = 1 / 30;

// The owner's wording for an item that cannot air. Unlike filler's, it names
// no time: the session cannot know when programming resumes.
const STAND_IN_MESSAGE = "Programming offline";

// Drops frame lookahead, which would hold first output back while input is
// read at wall-clock speed. The tune's sliced threads are turned back off:
// they fall behind real time when every core is busy (ADR 0018). One unit,
// because the second setting only corrects the first.
const ZERO_LATENCY_TUNING = [
  "-tune",
  "zerolatency",
  "-x264-params",
  "sliced-threads=0",
] as const;

type ProgramItem = Extract<SignalPlayoutItem, { kind: "program" }>;
type FillerItem = Extract<SignalPlayoutItem, { kind: "filler" }>;

/** How the packager renders what it generates rather than reads. */
interface FfmpegArgumentOptions {
  /** The font filler messages are drawn in; unset uses fontconfig's default. */
  fontFile?: string | undefined;
  /**
   * Marks a session's first process, which a tune request waits on and its
   * first viewer joins. A program without a black tail starts up to the join
   * backlog earlier in its media and bursts that span, so the first viewer
   * gets the backlog later joiners replay (ADR 0018) while the live edge
   * stays on schedule. A burst reads its input at once, so x264's frame
   * lookahead costs it nothing and its plan's preset sets how long the tune
   * waits. A first process with nothing to burst drops the lookahead: under
   * `-re` pacing, it held first output for about 1.8 s. A prepared process
   * keeps the lookahead and no burst, because its lead hides the startup and
   * the retained signal already holds the backlog (ADR 0016).
   */
  startsSession?: boolean;
}

/**
 * Validates one selected item and expresses its packaging plan as argv. Every
 * choice of size, rate, and encoder setting is kraziMorph's.
 */
export function buildFfmpegArguments(
  item: SignalPlayoutItem,
  plan: PackagingPlan,
  options: FfmpegArgumentOptions = {},
): readonly string[] {
  return item.kind === "filler"
    ? fillerArguments(item, plan, options)
    : programArguments(item, plan, options);
}

/**
 * How much media before its offset a session's first process bursts, so its
 * first viewer joins with the backlog later viewers replay (ADR 0018): up to
 * the join backlog, never before the media's start. Filler and black tails
 * are paced by real-time filters from their first frame, which would undo a
 * burst, so they start with none.
 */
export function sessionBacklogMs(item: SignalPlayoutItem): number {
  if (item.kind === "filler" || item.blackTailMs > 0) return 0;
  return Math.min(JOIN_BACKLOG_MS, item.mediaOffsetMs);
}

/** Packages a program from its media, generating any stream it lacks. */
function programArguments(
  item: ProgramItem,
  plan: PackagingPlan,
  { startsSession = false }: FfmpegArgumentOptions,
): readonly string[] {
  const invalidField = findInvalidField(item);
  if (invalidField !== undefined) {
    throw invalidPlayoutItem(invalidField);
  }
  // A stream the media lacks is generated, so every item reaches the same
  // two output streams: silence for audio, black for video. Generated inputs
  // follow the media at input 0 in this order.
  const blackVideo = blackVideoSource(plan);
  const generatedSources = [
    ...(item.hasAudio ? [] : [SILENT_AUDIO_SOURCE]),
    ...(item.hasVideo ? [] : [blackVideo]),
  ];
  const inputIndex = (source: string): number =>
    generatedSources.indexOf(source) + 1;
  const audioStream = item.hasAudio
    ? "0:a:0"
    : `${inputIndex(SILENT_AUDIO_SOURCE)}:a:0`;
  const videoStream = item.hasVideo ? "0:v:0" : `${inputIndex(blackVideo)}:v:0`;
  const hasBlackTail = item.blackTailMs > 0;
  const backlogMs = startsSession ? sessionBacklogMs(item) : 0;
  const pictureFilter = programVideoFilter(item, plan);

  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "warning",
    "-re",
    ...(backlogMs > 0
      ? ["-readrate_initial_burst", millisecondsToDecimalSeconds(backlogMs)]
      : []),
    "-ss",
    millisecondsToDecimalSeconds(item.mediaOffsetMs - backlogMs),
    // A black tail stops the media read at its span so the output can run on.
    ...(hasBlackTail
      ? ["-t", millisecondsToDecimalSeconds(item.playDurationMs)]
      : []),
    "-i",
    item.mediaPath,
    ...generatedSources.flatMap((source) => ["-f", "lavfi", "-i", source]),
    "-t",
    millisecondsToDecimalSeconds(
      backlogMs + item.playDurationMs + item.blackTailMs,
    ),
    "-map",
    videoStream,
    "-map",
    audioStream,
    ...encodedOutput(plan, {
      zeroLatency: (startsSession && backlogMs === 0) || hasBlackTail,
      videoFilter: hasBlackTail
        ? `${pictureFilter},${BLACK_TAIL_VIDEO_FILTER}`
        : pictureFilter,
      // `-re` paces input reads only, so the generated tail needs its own
      // wall-clock pacing. Pacing audio alone holds the interleaved video
      // too; a video `realtime` stage stacks with encoder buffering and can
      // lag. Synthesized silence never ends, so only source audio needs
      // padding.
      audioFilter: hasBlackTail
        ? item.hasAudio
          ? "apad,arealtime"
          : "arealtime"
        : undefined,
    }),
  ];
}

/**
 * Packages planned filler from generated sources alone: black video with
 * the message drawn centered, over silence, for exactly its airtime. Like
 * the black tail it reads nothing paced, so pacing the audio holds the
 * interleaved video to wall-clock time.
 */
function fillerArguments(
  item: FillerItem,
  plan: PackagingPlan,
  { fontFile }: FfmpegArgumentOptions,
): readonly string[] {
  if (!isPositiveSafeInteger(item.airtimeMs)) {
    throw invalidPlayoutItem("airtimeMs");
  }
  if (item.message === "") throw invalidPlayoutItem("message");
  const drawtext = [
    `text=${escapeFilterValue(item.message)}`,
    // Messages are shown as written; `%{...}` is never expanded.
    "expansion=none",
    ...(fontFile === undefined
      ? []
      : [`fontfile=${escapeFilterValue(fontFile)}`]),
    "fontcolor=white",
    `fontsize=${Math.round(plan.canvas.width * CARD_TEXT_FRACTION)}`,
    "x=(w-text_w)/2",
    "y=(h-text_h)/2",
  ].join(":");
  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "warning",
    "-f",
    "lavfi",
    "-i",
    blackVideoSource(plan),
    "-f",
    "lavfi",
    "-i",
    SILENT_AUDIO_SOURCE,
    "-t",
    millisecondsToDecimalSeconds(item.airtimeMs),
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    ...encodedOutput(plan, {
      zeroLatency: true,
      videoFilter: `drawtext=${drawtext}`,
      audioFilter: "arealtime",
    }),
  ];
}

/**
 * Packages the stand-in for an item that cannot air (ADR 0020): filler's
 * card reading `STAND_IN_MESSAGE`, read from nothing, for at most the
 * item's whole airtime. The next commit truncates it, so it never needs the
 * time actually left. `plan` is the replaced item's, so the picture keeps its
 * size and rate when the card cuts in.
 */
export function buildStandInArguments(
  item: SignalPlayoutItem,
  plan: PackagingPlan,
  options: FfmpegArgumentOptions = {},
): readonly string[] {
  return fillerArguments(
    {
      kind: "filler",
      channelId: item.channelId,
      message: STAND_IN_MESSAGE,
      airtimeMs:
        item.kind === "filler"
          ? item.airtimeMs
          : item.playDurationMs + item.blackTailMs,
    },
    plan,
    options,
  );
}

/**
 * Fits a program's picture inside its canvas without changing its shape, with
 * black bars where the two differ. FFmpeg turns a rotate-flagged video
 * upright before these filters, so it arrives in a shape its source facts do
 * not mention and only gains bars.
 */
function programVideoFilter(
  { sourceFacts }: ProgramItem,
  { canvas: { width, height }, crop, deinterlace }: PackagingPlan,
): string {
  const pixels = sourceFacts?.video?.sampleAspectRatio ?? null;
  return [
    // Before any scale, which would blend the two fields together.
    ...(deinterlace ? ["bwdif=mode=send_frame"] : []),
    // In stored pixels, so before they are made square. FFmpeg centers it on
    // the color grid. A frame smaller than the facts say, such as one turned
    // upright, is cut where it can be, because a crop past its edge fails.
    ...(crop === null
      ? []
      : [`crop=min(iw\\,${crop.width}):min(ih\\,${crop.height})`]),
    // The fit below keeps the shape of the stored frame and ignores its
    // sample aspect ratio, so non-square pixels are made square first.
    ...(pixels !== null && pixels.num !== pixels.den
      ? ["scale=iw*sar:ih"]
      : []),
    `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
    "setsar=1",
  ].join(",");
}

/** The generated picture for an item with none, already at its canvas and rate. */
function blackVideoSource({ canvas, frameRate }: PackagingPlan): string {
  return `color=c=black:s=${canvas.width}x${canvas.height}:r=${ratioText(frameRate)}`;
}

/** Writes a frame rate as FFmpeg reads it, exact for rates such as 24000/1001. */
function ratioText({ num, den }: PackagingPlan["frameRate"]): string {
  return den === 1 ? `${num}` : `${num}/${den}`;
}

/**
 * The encoder settings an item's plan chose, and the muxer settings every item
 * shares, so programs and filler reach one stable MPEG-TS stream layout: the
 * same codecs, one-second GOP, and PIDs across every FFmpeg process of a
 * session.
 */
function encodedOutput(
  { frameRate, video }: PackagingPlan,
  {
    zeroLatency,
    videoFilter,
    audioFilter,
  }: {
    /** Whether first output cannot wait for the encoder to look ahead. */
    zeroLatency: boolean;
    videoFilter: string;
    audioFilter: string | undefined;
  },
): string[] {
  // One keyframe a second at every rate, which the join backlog counts on
  // (ADR 0018).
  const gopFrames = `${Math.round(frameRate.num / frameRate.den)}`;
  return [
    "-c:v",
    video.encoder,
    "-preset",
    video.preset,
    "-crf",
    `${video.crf}`,
    ...(zeroLatency ? ZERO_LATENCY_TUNING : []),
    "-pix_fmt",
    "yuv420p",
    "-r",
    ratioText(frameRate),
    "-g",
    gopFrames,
    "-keyint_min",
    gopFrames,
    "-sc_threshold",
    "0",
    "-vf",
    videoFilter,
    ...(audioFilter === undefined ? [] : ["-af", audioFilter]),
    "-c:a",
    "aac",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-streamid",
    `0:${VIDEO_PID}`,
    "-streamid",
    "1:257",
    "-mpegts_start_pid",
    "256",
    "-mpegts_pmt_start_pid",
    "4096",
    "-f",
    "mpegts",
    "pipe:1",
  ];
}

/**
 * Escapes a value placed in a filter option inside a `-vf` filtergraph:
 * first for the option parser (`\`, `'`, `:`), then for the filtergraph
 * parser (`\`, `'`, `[`, `]`, `,`, `;`), so any message or font path is
 * read as text, never as filter syntax. No shell is involved.
 */
function escapeFilterValue(value: string): string {
  return value
    .replace(/[\\':]/g, (character) => `\\${character}`)
    .replace(/[\\'[\],;]/g, (character) => `\\${character}`);
}

type PackagingField =
  | "airtimeMs"
  | "blackTailMs"
  | "hasAudio"
  | "hasVideo"
  | "mediaOffsetMs"
  | "message"
  | "playDurationMs";

/**
 * Returns the first field FFmpeg cannot be given as-is, or undefined when the
 * item can be packaged. Checked in a fixed order, so an item with several bad
 * fields always reports the same one.
 */
function findInvalidField(item: ProgramItem): PackagingField | undefined {
  if (!isNonNegativeSafeInteger(item.mediaOffsetMs)) return "mediaOffsetMs";
  if (!isPositiveSafeInteger(item.playDurationMs)) return "playDurationMs";
  if (!isNonNegativeSafeInteger(item.blackTailMs)) return "blackTailMs";
  if (typeof item.hasAudio !== "boolean") return "hasAudio";
  if (typeof item.hasVideo !== "boolean") return "hasVideo";
  return undefined;
}

/** Converts exact integer milliseconds without introducing float rounding. */
function millisecondsToDecimalSeconds(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1_000);
  const remainder = milliseconds % 1_000;
  return `${seconds}.${remainder.toString().padStart(3, "0")}`;
}

/** Avoids echoing values or media paths into externally visible errors. */
function invalidPlayoutItem(field: PackagingField): SignalError {
  return new SignalError(
    "invalid_playout_item",
    `Signal playout item has an invalid ${field}`,
    { field },
  );
}
