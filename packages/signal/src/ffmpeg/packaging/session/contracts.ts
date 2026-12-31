import type { PackagingPlan } from "../../../krazi-morph/contracts.js";
import type {
  Clock,
  DurationMs,
  TimerScheduler,
} from "../../../runtime/clock.js";
import type { SignalLogger } from "../../../runtime/signal-logger.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";
import type { EncoderEvidence } from "../../../video-encoder/contracts.js";
import type { OutputReadinessInspector } from "../../contracts.js";
import type { FfmpegProcess } from "../../process/ffmpeg-process.js";

/** How long a process may take to produce usable output before it fails. */
export type ReadinessTimeout = {
  /** Counted from its start, whatever it writes meanwhile. */
  overallMs: number;
  /** How long it may write nothing at all; unset allows silence throughout. */
  silenceMs?: number;
};

/** A started FFmpeg process and the plan its argv expresses. */
export type PlannedProcess = { process: FfmpegProcess; plan: PackagingPlan };

/** What a session needs from its packager to start and judge each item's FFmpeg process. */
export type FfmpegSignalSessionOptions = {
  /**
   * Decides when the first process, or what replaces it, makes the session ready
   * for its first viewer, given how much backlog that viewer has yet to get.
   */
  createInitialReadinessInspector: (
    plan: PackagingPlan,
    backlogMs: DurationMs,
  ) => OutputReadinessInspector;
  /** Decides when each prepared process is ready for its commit. */
  createReadinessInspector: () => OutputReadinessInspector;
  /** Decides when a process has written a picture, the proof its encoder works. */
  createPictureInspector: () => OutputReadinessInspector;
  /** Decides how an item is encoded, given the plan of the one it follows. */
  planItem: (item: SignalPlayoutItem, previous: PackagingPlan) => PackagingPlan;
  /** Validates an item by building its argv, then starts its FFmpeg process. */
  startProcess: (item: SignalPlayoutItem, plan: PackagingPlan) => FfmpegProcess;
  /**
   * Whether a plan draws a logo that is gone since. FFmpeg opens it again when a
   * file changes size partway, and ends over it.
   */
  hasLostLogo: (item: SignalPlayoutItem, plan: PackagingPlan) => boolean;
  /**
   * Starts the `rest` of an item on the plan it had, less a bug whose logo
   * is gone since.
   */
  startRestart: (
    rest: SignalPlayoutItem,
    plan: PackagingPlan,
  ) => PlannedProcess;
  /**
   * Plans an item again in software and starts the `rest` of it; without a
   * `previous` plan it is still planned as its session's first, for speed.
   */
  startRetry: (
    item: SignalPlayoutItem,
    rest: SignalPlayoutItem,
    previous: PackagingPlan | undefined,
  ) => PlannedProcess;
  /** Plans the offline card for an item that cannot air on that item's picture, and starts it. */
  startStandIn: (
    item: SignalPlayoutItem,
    replaced: PackagingPlan,
  ) => PlannedProcess;
  /** Whether a program's media can be read before its process starts. */
  isMediaPresent: (mediaPath: string) => Promise<boolean>;
  timers: TimerScheduler;
  /** Times how long the broadcast has carried nothing when an item takes over. */
  clock: Clock;
  /** When a first process on hardware gives way to its software retry. */
  initialHardwareTimeout: ReadinessTimeout;
  /** How long a prepared process or a stand-in may stay silent, from its start, before it fails. */
  itemReadinessTimeoutMs: number;
  /** How long the broadcast may stay silent, before or after an item's first output, before a stand-in airs. */
  outputStallTimeoutMs: number;
  /** How much output a prepared process may hold before its commit. */
  preparedOutputLimitBytes: number;
  encoderEvidence: EncoderEvidence | undefined;
  logger: SignalLogger;
};
