import type {
  PackagingPlan,
  VideoEncoding,
} from "../../../krazi-morph/contracts.js";

type FrameRate = PackagingPlan["frameRate"];

// Drops frame lookahead, which would hold first output back while input is
// read at wall-clock speed. The tune's sliced threads are turned back off:
// they fall behind real time when every core is busy (ADR 0018). One unit,
// because the second setting only corrects the first. Hardware encoders have
// neither the lookahead nor these options.
const ZERO_LATENCY_TUNING = [
  "-tune",
  "zerolatency",
  "-x264-params",
  "sliced-threads=0",
] as const;

// Copies finished frames to the graphics chip, in the layout it encodes from.
const VAAPI_UPLOAD_FILTER = "format=nv12,hwupload";

/** Opens the graphics chip VAAPI encodes on; goes before the inputs. */
export function videoDeviceArguments(video: VideoEncoding): string[] {
  return video.encoder === "h264_vaapi"
    ? ["-init_hw_device", `vaapi=va:${video.device}`, "-filter_hw_device", "va"]
    : [];
}

/**
 * Expresses the encoder a plan chose, with one keyframe a second at every
 * rate, which the join backlog counts on (ADR 0018).
 */
export function videoEncoderArguments(
  video: VideoEncoding,
  {
    frameRate,
    filter,
    zeroLatency,
  }: {
    frameRate: FrameRate;
    /** What to do to each frame before it is encoded; unset does nothing. */
    filter?: string;
    /** Whether first output cannot wait for x264 to look ahead. */
    zeroLatency: boolean;
  },
): string[] {
  const gopFrames = `${Math.round(frameRate.num / frameRate.den)}`;
  const timing = ["-r", ratioText(frameRate), "-g", gopFrames];
  const filters = filter === undefined ? [] : [filter];
  switch (video.encoder) {
    case "libx264":
      return [
        ...["-c:v", video.encoder],
        ...["-preset", video.preset, "-crf", `${video.crf}`],
        ...(zeroLatency ? ZERO_LATENCY_TUNING : []),
        ...["-pix_fmt", "yuv420p"],
        ...timing,
        ...["-keyint_min", gopFrames, "-sc_threshold", "0"],
        ...videoFilterArguments(filters),
      ];
    case "h264_vaapi":
      // No `-pix_fmt`: the frames are already on the graphics chip. The upload
      // comes last, because every other filter works in system memory. When a
      // file changes size or pixel format partway, FFmpeg would add a scaler of
      // its own after the upload, which cannot read those frames and ends the
      // program; the filters already fit every frame to the canvas. Spelled
      // `-noautoscale` because FFmpeg 7.1, unlike 6.1, reads the `0` of
      // `-autoscale 0` as an output file.
      return [
        ...["-c:v", video.encoder],
        ...["-rc_mode", "CQP", "-qp", `${video.qp}`],
        "-noautoscale",
        ...timing,
        ...videoFilterArguments([...filters, VAAPI_UPLOAD_FILTER]),
      ];
    case "h264_nvenc":
      return [
        ...["-c:v", video.encoder],
        ...["-preset", video.preset],
        ...["-rc", "vbr", "-b:v", "0", "-cq", `${video.cq}`],
        // Keyframes only where the GOP puts them, each one a clean join point.
        ...["-no-scenecut", "1", "-forced-idr", "1"],
        ...["-pix_fmt", "yuv420p"],
        ...timing,
        ...videoFilterArguments(filters),
      ];
  }
}

/** Writes a frame rate as FFmpeg reads it, exact for rates such as 24000/1001. */
export function ratioText({ num, den }: FrameRate): string {
  return den === 1 ? `${num}` : `${num}/${den}`;
}

/** Chains the filters in order, or adds none, since FFmpeg refuses an empty chain. */
function videoFilterArguments(filters: readonly string[]): string[] {
  return filters.length === 0 ? [] : ["-vf", filters.join(",")];
}
