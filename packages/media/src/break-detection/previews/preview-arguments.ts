import type { TimeSpan } from "../contracts.js";
import { FILE_TIMES, seconds, seekStretch } from "../decoding/seek-stretch.js";

/**
 * How far past the instant a frame may be. Long enough for a slide that stays
 * up for seconds; FFmpeg stops at the first frame, so it costs nothing.
 */
const FRAME_REACH_MS = 5_000;

/**
 * Fits the picture into the dialog, never enlarged, in square pixels: browsers
 * ignore the pixel shape of a JPEG. Sides are even because H.264 needs that.
 */
const FIT_DIALOG = [
  "scale=w='trunc(min(min(640,480*dar),iw*sar)/2)*2':h='trunc(ow/dar/2)*2'",
  "setsar=1",
];

/**
 * Writes the first frame shown at or after an instant to stdout, as a JPEG, or
 * nothing when the picture has ended by then.
 */
export function buildFrameArguments(path: string, atMs: number): string[] {
  const { inputOptions, trim } = seekStretch(path, {
    startMs: atMs,
    endMs: atMs + FRAME_REACH_MS,
  });
  const filters = [
    ...(trim === undefined ? [] : [`trim=${trim}`]),
    ...FIT_DIALOG,
    "format=yuvj420p",
  ];
  return [
    ...["-nostdin", "-nostats", "-v", "error", ...FILE_TIMES],
    ...[...inputOptions, "-i", path, "-map", "0:V:0"],
    ...["-vf", filters.join(","), "-frames:v", "1"],
    ...["-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "-"],
  ];
}

/**
 * Writes one stretch to stdout as an MP4 a browser's `<video>` plays: H.264
 * and stereo AAC, or no sound when the file has none.
 *
 * Both streams move back by the same amount, so they stay together. The MP4 is
 * fragmented because a pipe cannot be rewound to write an index, and has no
 * B-frames because an index written first cannot make up for the delay they add
 * to the picture. The bit rate is capped so that a clip's size follows from its
 * length.
 *
 * FFmpeg fails when the stretch has neither picture nor sound. It would
 * otherwise succeed with an MP4 that has a header and nothing to play.
 */
export function buildClipArguments(path: string, stretch: TimeSpan): string[] {
  const { inputOptions, trim } = seekStretch(path, stretch);
  const start = seconds(stretch.startMs);
  const picture = [
    ...(trim === undefined ? [] : [`trim=${trim}`]),
    `setpts=PTS-${start}/TB`,
    ...FIT_DIALOG,
    "format=yuv420p",
  ];
  const sound = [
    ...(trim === undefined ? [] : [`atrim=${trim}`]),
    `asetpts=PTS-${start}/TB`,
  ];
  return [
    ...["-nostdin", "-nostats", "-v", "error", ...FILE_TIMES],
    ...["-abort_on", "empty_output"],
    ...[...inputOptions, "-i", path, "-map", "0:V:0", "-map", "0:a:0?"],
    ...["-vf", picture.join(","), "-c:v", "libx264", "-preset", "veryfast"],
    ...["-bf", "0", "-crf", "26", "-maxrate", "2M", "-bufsize", "4M"],
    ...["-af", sound.join(","), "-c:a", "aac", "-ac", "2", "-b:a", "128k"],
    ...["-movflags", "frag_keyframe+empty_moov+default_base_moof"],
    ...["-f", "mp4", "-"],
  ];
}
