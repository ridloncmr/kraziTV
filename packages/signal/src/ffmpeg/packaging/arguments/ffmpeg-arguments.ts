import {
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
} from "@krazitv/process";

import { SignalError } from "../../../errors.js";
import { JOIN_BACKLOG_MS } from "../../join-backlog.js";
import { VIDEO_PID } from "../../mpeg-ts/mpeg-ts-packet-run.js";
import type { PackagingPlan } from "../../../krazi-morph/contracts.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";
import {
  ratioText,
  videoDeviceArguments,
  videoEncoderArguments,
} from "./video-encoder-arguments.js";

const BLACK_TAIL_VIDEO_FILTER = "tpad=stop_mode=add:stop=-1:color=black";

// What a file cut off before its cataloged length gets, up to its airtime. A
// black tail is only planned from that length, so nothing else fills the time,
// and a viewer never gets it back (ADR 0020). It repeats the last frame, because
// FFmpeg makes black even for a file with no frame left, which would then air
// instead of the card held for it. FFmpeg writes all this as the file ends, about
// three seconds ahead, which leaves the card ample time to follow it.
const CUT_OFF_TAIL_VIDEO_FILTER = "tpad=stop_mode=clone:stop_duration=3.5";
const CUT_OFF_TAIL_AUDIO_FILTER = "apad=pad_dur=3.5";

// A card's text is this fraction of the canvas width, so the whole message
// fits at every size: 64 pixels at 1920.
const CARD_TEXT_FRACTION = 1 / 30;

// How far ahead of its airtime a program must be read so its last frames are
// encoded before the boundary cuts it. FFmpeg's start and x264's lookahead took
// about 2 s on the reference machine. This is what a prepared process gets, the
// server's 3 s lead and FFmpeg's own half-second burst, so a program airs the
// same either way. It must stay under the session's five-second stall limit, or
// a program that finishes early is taken for a stalled one (ADR 0018).
export const READ_AHEAD_MS = 3_500;
// The same with x264's lookahead off, where only its frame threads hold frames
// back: 0.9 s on the reference machine. Kept short, because a program cut late
// airs past the cut by however far it is ahead, and 2 s took that over a second.
const ZERO_LATENCY_READ_AHEAD_MS = 1_500;
// What FFmpeg reads at once under `-re` unless told otherwise.
const FFMPEG_DEFAULT_BURST_MS = 500;

/**
 * What a program's process passes so it makes up lost time as fast as it can.
 * FFmpeg 8 otherwise reads at only 1.05 times real time once it is behind, so
 * after a slow burst or a stalled read it is still behind at the boundary, which
 * cuts the program's end (ADR 0018). The value is past any encoder's speed, so
 * it never limits one. FFmpeg 6 and 7 have no such limit and refuse the option.
 */
export const CATCH_UP_ARGUMENTS = ["-readrate_catchup", "1000"] as const;

// How high a raise may take a clip's peaks, where 0 dB is full scale. AAC gives
// sudden sounds higher peaks than it was given, by about 5 dB in a burst of noise
// on FFmpeg 6.1, and a viewer's player cuts off what passes full scale.
const RAISED_PEAK_DB = -6;

type ProgramItem = Extract<SignalPlayoutItem, { kind: "program" }>;
type OffAirItem = Extract<SignalPlayoutItem, { kind: "off_air" }>;

/** How the packager renders what it generates rather than reads. */
interface FfmpegArgumentOptions {
  /**
   * The font off-air messages are drawn in; unset uses fontconfig's default.
   */
  fontFile?: string | undefined;
  /**
   * Marks a session's first process, which a tune request waits on and its
   * first viewer joins. A program without a black tail starts up to the join
   * backlog earlier in its media and bursts that span, so the first viewer
   * gets the backlog later joiners replay (ADR 0018) while the live edge
   * stays on schedule. A burst reads its input at once, so x264's frame
   * lookahead costs it nothing and its plan's preset sets how long the tune
   * waits. A first process with no backlog drops x264's lookahead: under `-re`
   * pacing, it held first output for about 1.8 s. A prepared process keeps the
   * lookahead and starts at its offset, because its lead hides the startup and
   * the retained signal already holds the backlog (ADR 0016).
   */
  startsSession?: boolean;
  /**
   * How long before its item airs the process starts: negative when the item
   * is already due, as at a tune. What this falls short of a full lead is
   * burst, or the boundary would cut the item's end by its startup. Unset is a
   * full lead.
   */
  leadMs?: number;
  /** Whether this FFmpeg takes `CATCH_UP_ARGUMENTS`; unset leaves them out. */
  hasCatchUpRate?: boolean | undefined;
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
  return item.kind === "off_air"
    ? offAirArguments(item, plan, options)
    : programArguments(item, plan, options);
}

/**
 * How much media before its offset a session's first process bursts, so its
 * first viewer joins with the backlog later viewers replay (ADR 0018): up to
 * the join backlog, never before the item's own start, so a viewer who joins
 * just after a break never sees the scene before it. Off-air time and black
 * tails are paced by real-time filters from their first frame, which would undo
 * a burst, so they start with none.
 */
export function sessionBacklogMs(item: SignalPlayoutItem): number {
  if (item.kind === "off_air" || item.blackTailMs > 0) return 0;
  return Math.min(JOIN_BACKLOG_MS, item.mediaOffsetMs - item.startOffsetMs);
}

/**
 * How much media a program's process reads at once before `-re` paces it: the
 * backlog its first viewer joins with, and what its lead does not cover of its
 * own startup and encoder delay. `-re` never makes up for either, so without
 * this the process stays behind the schedule and the boundary cuts the
 * program's last seconds (ADR 0018). A black tail's real-time filter would
 * undo a burst; its tail absorbs the delay instead.
 */
function initialBurstMs(
  item: ProgramItem,
  {
    backlogMs,
    leadMs,
    zeroLatency,
  }: { backlogMs: number; leadMs: number; zeroLatency: boolean },
): number {
  if (item.blackTailMs > 0) return 0;
  const readAheadMs = zeroLatency ? ZERO_LATENCY_READ_AHEAD_MS : READ_AHEAD_MS;
  return backlogMs + Math.max(0, readAheadMs - leadMs);
}

/** Packages a program from its media, generating any stream it lacks. */
function programArguments(
  item: ProgramItem,
  plan: PackagingPlan,
  {
    startsSession = false,
    leadMs = READ_AHEAD_MS,
    hasCatchUpRate = false,
  }: FfmpegArgumentOptions,
): readonly string[] {
  const invalidField = findInvalidField(item);
  if (invalidField !== undefined) {
    throw invalidPlayoutItem(invalidField);
  }
  // A stream the media lacks is generated, so every item reaches the same
  // two output streams: silence for audio, black for video. Generated inputs
  // follow the media at input 0 in this order.
  const silentAudio = silentAudioSource(plan);
  const blackVideo = blackVideoSource(plan);
  const generatedSources = [
    ...(item.hasAudio ? [] : [silentAudio]),
    ...(item.hasVideo ? [] : [blackVideo]),
  ];
  const inputIndex = (source: string): number =>
    generatedSources.indexOf(source) + 1;
  const audioStream = item.hasAudio
    ? "0:a:0"
    : `${inputIndex(silentAudio)}:a:0`;
  const videoStream = item.hasVideo ? "0:v:0" : `${inputIndex(blackVideo)}:v:0`;
  const hasBlackTail = item.blackTailMs > 0;
  const backlogMs = startsSession ? sessionBacklogMs(item) : 0;
  const zeroLatency = (startsSession && backlogMs === 0) || hasBlackTail;
  const burstMs = initialBurstMs(item, { backlogMs, leadMs, zeroLatency });
  const outputSeconds = millisecondsToDecimalSeconds(
    backlogMs + item.playDurationMs + item.blackTailMs,
  );
  // A generated stream never ends by itself, so it ends with the file's, which
  // is held to the airtime by its own filter: with `-t` on both, `-shortest`
  // drops a whole file's last frame when it ends just past the airtime.
  const endsWithFile = generatedSources.length === 1 && !hasBlackTail;
  const videoTail = hasBlackTail
    ? BLACK_TAIL_VIDEO_FILTER
    : endsWithFile && item.hasVideo
      ? `${CUT_OFF_TAIL_VIDEO_FILTER},trim=duration=${outputSeconds}`
      : CUT_OFF_TAIL_VIDEO_FILTER;
  const audioTail = endsWithFile
    ? `${CUT_OFF_TAIL_AUDIO_FILTER},atrim=duration=${outputSeconds}`
    : CUT_OFF_TAIL_AUDIO_FILTER;

  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "warning",
    ...videoDeviceArguments(plan.video),
    "-re",
    ...(hasCatchUpRate ? CATCH_UP_ARGUMENTS : []),
    ...(burstMs > FFMPEG_DEFAULT_BURST_MS
      ? ["-readrate_initial_burst", millisecondsToDecimalSeconds(burstMs)]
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
    ...(endsWithFile ? ["-shortest"] : ["-t", outputSeconds]),
    "-map",
    videoStream,
    "-map",
    audioStream,
    // A file cut off before this item's part of it has no picture to give, only
    // generated silence. Failing then brings in the offline card (ADR 0020).
    ...["-abort_on", "empty_output_stream"],
    ...encodedOutput(plan, {
      zeroLatency,
      videoFilter: `${programVideoFilter(item, plan)},${videoTail}`,
      // `-re` paces input reads only, so the generated tail needs its own
      // wall-clock pacing. Pacing audio alone holds the interleaved video
      // too; a video `realtime` stage stacks with encoder buffering and can
      // lag. Synthesized silence never ends, so only source audio needs
      // padding.
      audioFilter: hasBlackTail
        ? item.hasAudio
          ? "apad,arealtime"
          : "arealtime"
        : item.hasAudio
          ? audioTail
          : undefined,
    }),
  ];
}

/**
 * Packages planned off-air time from generated sources alone: black video with
 * the message drawn centered, over silence, for exactly its airtime. Like
 * the black tail it reads nothing paced, so pacing the audio holds the
 * interleaved video to wall-clock time.
 */
function offAirArguments(
  item: OffAirItem,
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
    silentAudioSource(plan),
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
 * Fits a program's picture inside its canvas without changing its shape, with
 * black bars where the two differ. FFmpeg turns a rotate-flagged video
 * upright before these filters, so it arrives in a shape its source facts do
 * not mention: it gains bars, and a shape hint may cut the upright picture.
 */
function programVideoFilter(
  item: ProgramItem,
  { canvas: { width, height }, crop, deinterlace, frameRate }: PackagingPlan,
): string {
  const { sourceFacts } = item;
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
    // Before any tail, which must be made at the rate aired.
    ...(isOffRateClip(item, frameRate) ? [`fps=${ratioText(frameRate)}`] : []),
  ].join(",");
}

/**
 * Whether a clip's picture must be moved to its show's rate by a filter, which
 * puts each frame at its nearest instant. `-r` alone lets a faster clip's frames
 * fall more than a whole frame behind its sound before it drops one. A clip
 * already at the rate is left to `-r`: joined between two frames, the filter
 * could repeat one and drop the next.
 */
function isOffRateClip(
  { canvasSource, sourceFacts }: ProgramItem,
  { num, den }: PackagingPlan["frameRate"],
): boolean {
  const own = sourceFacts?.video?.frameRate ?? null;
  return (
    canvasSource !== null && (own === null || own.num * den !== num * own.den)
  );
}

/** The generated picture for an item with none, already at its canvas and rate. */
function blackVideoSource({ canvas, frameRate }: PackagingPlan): string {
  return `color=c=black:s=${canvas.width}x${canvas.height}:r=${ratioText(frameRate)}`;
}

/** The generated sound for an item with none, already in the session's layout. */
function silentAudioSource({ audio }: PackagingPlan): string {
  return `anullsrc=channel_layout=${layoutName(audio)}:sample_rate=48000`;
}

/** FFmpeg's name for the session's speaker layout. */
function layoutName({ channels }: PackagingPlan["audio"]): string {
  return channels === 6 ? "5.1" : "stereo";
}

/**
 * Applies a plan's gain. Lowering changes everything alike. Raising stops at
 * `RAISED_PEAK_DB`: a peak that would pass it is raised only that far, and one
 * the file already had above it is left as it was. So no moment of a clip comes
 * out quieter for being raised, and no peak is pushed past full scale.
 */
function gainFilter(gainDb: number): string {
  if (gainDb < 0) return `volume=${gainDb}dB`;
  const fullRaiseTo = (RAISED_PEAK_DB - gainDb).toFixed(1);
  const points = [
    `-90/${(gainDb - 90).toFixed(1)}`,
    `${fullRaiseTo}/${RAISED_PEAK_DB}`,
    `${RAISED_PEAK_DB}/${RAISED_PEAK_DB}`,
    "0/0",
  ];
  // No attack, so not even the first peak gets past, and no delay to the sound.
  return `compand=attacks=0:decays=0.05:points=${points.join("|")}`;
}

/**
 * Puts the sound in the layout aired before anything else works on it, or
 * nothing where `-ac` alone is enough. A raise needs it done first, because
 * mixing speakers together afterward could raise the peaks again, and done in
 * float, because FFmpeg mixes whole-number sound such as FLAC down 7.7 dB
 * quieter.
 */
function layoutFilters({ audio, gainDb }: PackagingPlan): string[] {
  const layout = `channel_layouts=${layoutName(audio)}`;
  if (gainDb > 0) {
    return [`aformat=sample_fmts=fltp:${layout}`, "aresample=48000"];
  }
  return audio.channels === 6 ? [`aformat=${layout}`] : [];
}

/**
 * The encoder settings an item's plan chose, and the muxer settings every item
 * shares, so programs and off-air time reach one stable MPEG-TS stream layout:
 * the same codecs, one-second GOP, and PIDs across every FFmpeg process of a
 * session.
 */
function encodedOutput(
  plan: PackagingPlan,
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
  const { frameRate, video, audio, gainDb } = plan;
  const surround = audio.channels === 6;
  // In this order, so a black tail pads sound already in its layout.
  const audioFilters = [
    ...layoutFilters(plan),
    ...(gainDb === 0 ? [] : [gainFilter(gainDb)]),
    ...(audioFilter === undefined ? [] : [audioFilter]),
  ];
  return [
    ...videoEncoderArguments(video, {
      frameRate,
      filter: videoFilter,
      zeroLatency,
    }),
    ...(audioFilters.length === 0 ? [] : ["-af", audioFilters.join(",")]),
    "-c:a",
    audio.codec,
    "-ar",
    "48000",
    "-ac",
    `${audio.channels}`,
    // Stereo's planned bitrate is the encoder's own default, so it goes unsaid.
    ...(surround ? ["-b:a", audio.bitrate] : []),
    "-streamid",
    `0:${VIDEO_PID}`,
    "-streamid",
    "1:257",
    "-mpegts_start_pid",
    "256",
    "-mpegts_pmt_start_pid",
    "4096",
    // The smallest sound packets FFmpeg writes: one frame each, but for near
    // silence. By default each batches about a fifth of a second, so a process
    // cut at a boundary loses up to two of them, and one that ends leaves a
    // short last packet the next item starts too far after (ADR 0021).
    "-pes_payload_size",
    "0",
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
