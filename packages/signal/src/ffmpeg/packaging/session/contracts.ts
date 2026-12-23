import type { PackagingPlan } from "../../../krazi-morph/contracts.js";
import type { TimerScheduler } from "../../../runtime/clock.js";
import type { SignalLogger } from "../../../runtime/signal-logger.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";
import type { EncoderEvidence } from "../../../video-encoder/contracts.js";
import type { OutputReadinessInspector } from "../../contracts.js";
import type { FfmpegProcess } from "../../process/ffmpeg-process.js";

/** What a session needs from its packager to start and judge each item's FFmpeg process. */
export type FfmpegSignalSessionOptions = {
  /** Decides when the first process, or its retry, makes the session ready for its first viewer. */
  createInitialReadinessInspector: () => OutputReadinessInspector;
  /** Decides when each prepared process is ready for its commit. */
  createReadinessInspector: () => OutputReadinessInspector;
  /** Decides how an item is encoded, given the plan of the one it follows. */
  planItem: (item: SignalPlayoutItem, previous: PackagingPlan) => PackagingPlan;
  /** Validates an item by building its argv, then starts its FFmpeg process. */
  startProcess: (item: SignalPlayoutItem, plan: PackagingPlan) => FfmpegProcess;
  /** Plans an item again in software and starts it; without a `previous` plan it starts the session. */
  startRetry: (
    item: SignalPlayoutItem,
    previous: PackagingPlan | undefined,
  ) => { process: FfmpegProcess; plan: PackagingPlan };
  /** Starts the offline card for an item that cannot air, on that item's plan. */
  startStandIn: (item: SignalPlayoutItem, plan: PackagingPlan) => FfmpegProcess;
  /** Whether a program's media can be read before its process starts. */
  isMediaPresent: (mediaPath: string) => Promise<boolean>;
  timers: TimerScheduler;
  /** How long the first process may stay silent, on hardware, before its software retry. */
  initialHardwareSilenceLimitMs: number;
  /** How long a prepared process or a stand-in may stay silent, from its start, before it fails. */
  itemReadinessTimeoutMs: number;
  /** How long an airing process may stop producing output before a stand-in replaces it. */
  outputStallTimeoutMs: number;
  /** How much output a prepared process may hold before its commit. */
  preparedOutputLimitBytes: number;
  encoderEvidence: EncoderEvidence | undefined;
  logger: SignalLogger;
};
