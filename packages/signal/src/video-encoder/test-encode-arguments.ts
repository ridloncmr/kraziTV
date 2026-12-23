import {
  videoDeviceArguments,
  videoEncoderArguments,
} from "../ffmpeg/packaging/arguments/video-encoder-arguments.js";
import { DEFAULT_BROADCAST_PROFILE } from "../krazi-morph/contracts.js";
import { hardwareVideo } from "../krazi-morph/plan-video.js";
import type { CheckedHeight, HardwareEncoder } from "./contracts.js";

const FRAME_RATE = 30;
const PATTERN_SECONDS = 4;

/**
 * Builds a test encode of a generated pattern, discarding the output. It
 * runs unpaced and reports progress on stdout, which is where the encoding
 * speed is read, leaving stderr to say why a failure happened. Frames start
 * in system memory, as a program's filtered frames do, so the measured speed
 * includes their upload. The encoder gets a program's own arguments under the
 * default profile, what an unchanged channel uses.
 */
export function buildTestEncodeArguments(
  encoder: HardwareEncoder,
  height: CheckedHeight,
): string[] {
  const width = (height * 16) / 9;
  const { value: video } = hardwareVideo(encoder, DEFAULT_BROADCAST_PROFILE);
  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    "-nostats",
    "-progress",
    "pipe:1",
    ...videoDeviceArguments(video),
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${width}x${height}:rate=${FRAME_RATE}:duration=${PATTERN_SECONDS}`,
    ...videoEncoderArguments(video, {
      frameRate: { num: FRAME_RATE, den: 1 },
      zeroLatency: false,
    }),
    "-f",
    "null",
    "-",
  ];
}
