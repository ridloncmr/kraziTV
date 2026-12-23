import type { PackagingPlan } from "../../../krazi-morph/contracts.js";
import type { FfmpegSignalSessionOptions } from "./contracts.js";
import type { ProcessRole } from "./process-binding.js";

/** How long a process may stay silent before it has produced usable output. */
export type ReadinessTimeout = {
  ms: number;
  /**
   * `last_output` allows a process as long as it needs while it keeps writing,
   * such as one filling the first viewer's backlog.
   */
  countsFrom: "start" | "last_output";
};

/**
 * Bounds how long a process may take to produce usable output. A prepared one
 * and a stand-in count from their start. A session's first process has the
 * worker's startup timeout, but on hardware it fails sooner, once silent, so
 * its software retry can still be ready within that timeout (ADR 0023).
 */
export function readinessTimeoutFor(
  process: { plan: PackagingPlan; role: ProcessRole; prepared: boolean },
  limits: Pick<
    FfmpegSignalSessionOptions,
    "itemReadinessTimeoutMs" | "initialHardwareSilenceLimitMs"
  >,
): ReadinessTimeout | undefined {
  if (process.prepared || process.role === "stand_in") {
    return { ms: limits.itemReadinessTimeoutMs, countsFrom: "start" };
  }
  if (process.plan.video.encoder === "libx264") return undefined;
  return {
    ms: limits.initialHardwareSilenceLimitMs,
    countsFrom: "last_output",
  };
}
