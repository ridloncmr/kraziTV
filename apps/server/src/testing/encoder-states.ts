// Encoder states and check results for tests; production code must never import this module.
import { EncoderState, type EncoderCheckResult } from "@krazitv/signal";
import { pino } from "pino";

import { toSignalLogger } from "../channels/runtime/signal-log.js";

const NOTHING_FOUND: EncoderCheckResult = {
  encoder: null,
  maxCeiling: 1080,
  candidates: [],
};

/** What the reference machine's check finds: a chip that keeps up with 1440p. */
export const vaapiCheckResult = {
  encoder: { name: "h264_vaapi", device: "/dev/dri/renderD128" },
  maxCeiling: 1440,
  candidates: [
    {
      name: "h264_vaapi",
      status: "works",
      detail: "/dev/dri/renderD128: 2.8 times real time",
    },
  ],
} as const satisfies EncoderCheckResult;

/**
 * The real encoder state over a check the test scripts, so no suite starts
 * FFmpeg. By default each check finds nothing at once.
 */
export function encoderStateOver(
  detect: (signal: AbortSignal) => Promise<EncoderCheckResult> = () =>
    Promise.resolve(NOTHING_FOUND),
): EncoderState {
  return new EncoderState({
    detect,
    logger: toSignalLogger(pino({ level: "silent" })),
  });
}
