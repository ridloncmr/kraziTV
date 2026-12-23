import { useState } from "react";
import type { VideoEncoderReport } from "../http/contracts/video-encoder.js";
import { useResource } from "../http/resources/use-resource.js";

/** Where the server-wide video encoder setting is read and saved. */
export const VIDEO_ENCODER_PATH = "/settings/video-encoder";

/**
 * Reads the video encoder setting, and keeps reading it while the server is
 * checking the encoder, so a window opened during that check shows what it
 * finds without a refresh.
 */
export function useVideoEncoder(visible: boolean) {
  const [checking, setChecking] = useState(false);
  const read = useResource<VideoEncoderReport>(
    VIDEO_ENCODER_PATH,
    visible,
    checking ? 1_000 : 0,
  );
  const nowChecking = read.data?.checking ?? false;
  if (nowChecking !== checking) setChecking(nowChecking);
  return read;
}
