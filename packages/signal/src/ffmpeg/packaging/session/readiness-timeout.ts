import type { PackagingPlan } from "../../../krazi-morph/contracts.js";
import type {
  FfmpegSignalSessionOptions,
  ReadinessTimeout,
} from "./contracts.js";
import type { ProcessRole } from "./process-binding.js";

/**
 * Bounds how long a process may take to produce usable output. A session's
 * first process has only the worker's startup timeout, except on hardware: it
 * fails early enough, whatever it writes, for its software retry to be ready
 * within that timeout (ADR 0023).
 */
export function readinessTimeoutFor(
  process: { plan: PackagingPlan; role: ProcessRole; prepared: boolean },
  limits: Pick<
    FfmpegSignalSessionOptions,
    "itemReadinessTimeoutMs" | "initialHardwareTimeout"
  >,
): ReadinessTimeout | undefined {
  if (process.prepared || process.role === "stand_in") {
    return { overallMs: limits.itemReadinessTimeoutMs };
  }
  return process.plan.video.encoder === "libx264"
    ? undefined
    : limits.initialHardwareTimeout;
}
