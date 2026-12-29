import type { FfmpegCheckDependencies } from "../ffmpeg/process/run-ffmpeg-check.js";
import type {
  CheckedHeight,
  EncoderCandidate,
  EncoderCheckResult,
  HardwareEncoder,
} from "./contracts.js";
import { runTestEncode } from "./run-test-encode.js";

type DetectEncoderDependencies = FfmpegCheckDependencies & {
  /** Finds VAAPI devices anew on each check, since one may be passed in later. */
  listRenderNodes: () => Promise<readonly string[]>;
};

/**
 * Tries each hardware encoder in order, one test encode at a time, and stops
 * at the first that keeps up at 1080p. VAAPI comes before NVENC because it is
 * the one tested on real hardware. Rejects with the abort reason when
 * cancelled, so a partial result is never used.
 */
export async function detectEncoder(
  dependencies: DetectEncoderDependencies,
  signal: AbortSignal,
): Promise<EncoderCheckResult> {
  const renderNodes = await dependencies.listRenderNodes();
  const encoders: HardwareEncoder[] = [
    ...renderNodes.map((device) => ({ name: "h264_vaapi" as const, device })),
    { name: "h264_nvenc" },
  ];

  const candidates: EncoderCandidate[] = [];
  for (const encoder of encoders) {
    const candidate = await tryEncoder(encoder, 1080, dependencies, signal);
    candidates.push(candidate);
    if (candidate.status !== "works") continue;
    return {
      encoder,
      maxCeiling: await measureMaxCeiling(encoder, dependencies, signal),
      candidates,
    };
  }
  return { encoder: null, maxCeiling: 1080, candidates };
}

/** Climbs the larger sizes until one is too much for an encoder that passed 1080p. */
async function measureMaxCeiling(
  encoder: HardwareEncoder,
  dependencies: DetectEncoderDependencies,
  signal: AbortSignal,
): Promise<CheckedHeight> {
  let passed: CheckedHeight = 1080;
  for (const height of [1440, 2160] as const) {
    const { status } = await tryEncoder(encoder, height, dependencies, signal);
    if (status !== "works") break;
    passed = height;
  }
  return passed;
}

/**
 * Runs one test encode and names the render node in its detail, since a
 * machine can have several. A failure is logged as information: most machines
 * lack at least one of these encoders.
 */
async function tryEncoder(
  encoder: HardwareEncoder,
  height: CheckedHeight,
  dependencies: DetectEncoderDependencies,
  signal: AbortSignal,
): Promise<EncoderCandidate> {
  const { status, detail } = await runTestEncode(
    encoder,
    height,
    dependencies,
    signal,
  );
  if (status !== "works") {
    dependencies.logger.info("signal_encoder_check_failed", {
      ...encoder,
      height,
      status,
      detail,
    });
  }
  return {
    name: encoder.name,
    status,
    detail:
      encoder.name === "h264_vaapi" ? `${encoder.device}: ${detail}` : detail,
  };
}
