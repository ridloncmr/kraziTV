import type { CheckedHeight, HardwareEncoder } from "./contracts.js";

const FRAME_RATE = 30;
const PATTERN_SECONDS = 4;

/**
 * Builds a test encode of a generated pattern, discarding the output. It
 * runs unpaced and reports progress on stdout, which is where the encoding
 * speed is read, leaving stderr to say why a failure happened. Frames start
 * in system memory, as a program's filtered frames do, so the measured speed
 * includes their upload.
 */
export function buildTestEncodeArguments(
  encoder: HardwareEncoder,
  height: CheckedHeight,
): string[] {
  const width = (height * 16) / 9;
  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    "-nostats",
    "-progress",
    "pipe:1",
    ...(encoder.name === "h264_vaapi"
      ? [
          "-init_hw_device",
          `vaapi=va:${encoder.device}`,
          "-filter_hw_device",
          "va",
        ]
      : []),
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${width}x${height}:rate=${FRAME_RATE}:duration=${PATTERN_SECONDS}`,
    "-vf",
    encoder.name === "h264_vaapi" ? "format=nv12,hwupload" : "format=yuv420p",
    "-c:v",
    encoder.name,
    ...qualityArguments(encoder),
    "-g",
    String(FRAME_RATE),
    "-f",
    "null",
    "-",
  ];
}

/** Measures at Normal quality and Medium effort, what an unchanged channel uses. */
function qualityArguments(encoder: HardwareEncoder): string[] {
  return encoder.name === "h264_vaapi"
    ? ["-rc_mode", "CQP", "-qp", "22"]
    : ["-preset", "p4", "-rc", "vbr", "-b:v", "0", "-cq", "23"];
}
