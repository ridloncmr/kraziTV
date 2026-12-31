import { accessSync, constants } from "node:fs";

import {
  assertPositiveSafeInteger,
  type ProcessSpawner,
} from "@krazitv/process";

import { buildFfmpegArguments } from "./arguments/ffmpeg-arguments.js";
import { escapeFilterValue } from "./arguments/filters/escape-filter-value.js";
import { standInCard } from "./arguments/stand-in-card.js";
import { FfmpegProcess } from "../process/ffmpeg-process.js";
import type { PlannedProcess, ReadinessTimeout } from "./session/contracts.js";
import { FfmpegSignalSession } from "./session/ffmpeg-signal-session.js";
import { itemContext } from "./session/item-log-context.js";
import type { OutputReadinessInspector } from "../contracts.js";
import { INITIAL_HOLD_LIMIT_MS } from "../join-backlog.js";
import { MpegTsBacklogInspector } from "../mpeg-ts/mpeg-ts-backlog-inspector.js";
import { MpegTsReadinessInspector } from "../mpeg-ts/mpeg-ts-readiness-inspector.js";
import type {
  BroadcastProfile,
  PackagingPlan,
} from "../../krazi-morph/contracts.js";
import { planPackaging } from "../../krazi-morph/plan-packaging.js";
import { withoutStationBug } from "../../krazi-morph/plan-station-bug.js";
import type {
  Clock,
  DurationMs,
  TimerScheduler,
  TimestampMs,
} from "../../runtime/clock.js";
import type { SignalLogger } from "../../runtime/signal-logger.js";
import type {
  SignalPackager,
  SignalPlayoutItem,
  SignalSession,
} from "../../signal-packager/contracts.js";
import {
  SOFTWARE_ENCODER,
  type CurrentEncoder,
  type EncoderEvidence,
} from "../../video-encoder/contracts.js";

type FfmpegSignalPackagerDependencies = {
  spawner: ProcessSpawner;
  /**
   * Whether a prepared program's media can be read, checked before its
   * FFmpeg process starts so a missing file prepares a stand-in instead.
   */
  isMediaPresent: (mediaPath: string) => Promise<boolean>;
  /**
   * Whether a channel's logo can be read; unset looks on disk. Synchronous,
   * because a tune's first item has nowhere to wait, and safe because the logo is
   * one small file in kraziTV's own data folder. Never ask it about media, which
   * may be on a drive that is asleep.
   */
  isLogoPresent?: (logoPath: string) => boolean;
  timers: TimerScheduler;
  /** Times how long a first viewer's tune is held for the burst backlog. */
  clock: Clock;
  logger: SignalLogger;
  /** Executable to spawn; the server resolves `FFMPEG_PATH` before this point. */
  ffmpegPath: string;
  /**
   * Whether that FFmpeg lets its catch-up speed be set. Required, because
   * leaving it out only shows as programs losing their ends on FFmpeg 8.
   */
  hasCatchUpRate: boolean;
  terminationGraceMs?: number;
  /** How long a prepared item's FFmpeg process may stay silent before its preparation fails. */
  itemReadinessTimeoutMs?: number;
  /** How long the broadcast may stay silent, before or after an item's first output, before a stand-in airs. */
  outputStallTimeoutMs?: number;
  /** How much output a prepared process may hold before its commit (ADR 0016). */
  preparedOutputLimitBytes?: number;
  createReadinessInspector?: () => OutputReadinessInspector;
  /**
   * The font off-air messages are drawn in; unset uses fontconfig's default.
   */
  offAirFontFile?: string | undefined;
  /** What programs encode with now, read once per plan; unset is software. */
  currentEncoder?: (() => CurrentEncoder) | undefined;
  /** Told how hardware items fare, so an encoder that keeps failing is turned off. */
  encoderEvidence?: EncoderEvidence | undefined;
};

const DEFAULT_ITEM_READINESS_TIMEOUT_MS = 15_000;
// A healthy process writes several chunks a second. Viewers hold about ten
// seconds from their join backlog (ADR 0018), so a stand-in started after
// five seconds of silence reaches them before their picture freezes. The same
// limit bounds an item still opening at its boundary, so it has to leave room
// for the pause before one. A slow read that recovers is not lost: its item
// returns (ADR 0020).
const DEFAULT_OUTPUT_STALL_TIMEOUT_MS = 5_000;
// `INITIAL_HOLD_LIMIT_MS` for a first process on hardware, a second before the
// timeout below: one still writing its burst then airs with the backlog it has,
// so only one that is stuck fails and counts against the encoder.
const INITIAL_HARDWARE_HOLD_LIMIT_MS = 7_000;
// When a session's first hardware process gives way to its software retry. A
// software burst took about 3 s on the reference machine, so even the overall
// limit leaves it room in the server's 12 s startup timeout (ADR 0023).
const INITIAL_HARDWARE_TIMEOUT: ReadinessTimeout = {
  overallMs: 8_000,
  silenceMs: 5_000,
};
// A few seconds of 1080p MPEG-TS is a few megabytes; this bounds a
// preparation held far longer than its lead. Passing it ends the session, which
// a boundary that waits 8 s can do above about 37 Mbps (ADR 0018).
const DEFAULT_PREPARED_OUTPUT_LIMIT_BYTES = 64 * 1024 * 1024;

/** Creates one retained FFmpeg session per active channel worker. */
export class FfmpegSignalPackager implements SignalPackager {
  private readonly itemReadinessTimeoutMs: number;
  private readonly outputStallTimeoutMs: number;
  private readonly preparedOutputLimitBytes: number;

  /**
   * Keeps process and inspection dependencies explicit for deterministic
   * tests, and validates configuration so a bad value fails at startup.
   */
  constructor(private readonly dependencies: FfmpegSignalPackagerDependencies) {
    if (dependencies.ffmpegPath === "") {
      throw new RangeError("ffmpegPath must not be empty");
    }
    this.itemReadinessTimeoutMs =
      dependencies.itemReadinessTimeoutMs ?? DEFAULT_ITEM_READINESS_TIMEOUT_MS;
    assertPositiveSafeInteger(
      this.itemReadinessTimeoutMs,
      "itemReadinessTimeoutMs",
    );
    this.outputStallTimeoutMs =
      dependencies.outputStallTimeoutMs ?? DEFAULT_OUTPUT_STALL_TIMEOUT_MS;
    assertPositiveSafeInteger(
      this.outputStallTimeoutMs,
      "outputStallTimeoutMs",
    );
    this.preparedOutputLimitBytes =
      dependencies.preparedOutputLimitBytes ??
      DEFAULT_PREPARED_OUTPUT_LIMIT_BYTES;
    assertPositiveSafeInteger(
      this.preparedOutputLimitBytes,
      "preparedOutputLimitBytes",
    );
  }

  /**
   * Validates and starts one item synchronously so output can be drained at
   * once. Only this first process starts the session's way, with low latency
   * and the join backlog, because a tune request and its viewer wait on it;
   * the session starts prepared items normally. Every item is planned from
   * the one `broadcastProfile`, so a profile saved meanwhile never changes a
   * running broadcast.
   */
  start(
    initialItem: SignalPlayoutItem,
    broadcastProfile: BroadcastProfile,
  ): SignalSession {
    const initialPlan = this.planItem(initialItem, broadcastProfile, undefined);
    const process = this.spawnFor(
      initialItem,
      this.argumentsFor(initialItem, initialPlan, true),
    );
    const startedAt = this.dependencies.clock.now();
    const createReadinessInspector =
      this.dependencies.createReadinessInspector ??
      (() => new MpegTsReadinessInspector());

    return new FfmpegSignalSession(process, initialItem, initialPlan, {
      createInitialReadinessInspector: (plan, backlogMs) =>
        this.dependencies.createReadinessInspector?.() ??
        this.initialReadinessInspector(backlogMs, plan, startedAt),
      createReadinessInspector,
      // One keyframe, however long it takes.
      createPictureInspector: () =>
        this.dependencies.createReadinessInspector?.() ??
        new MpegTsBacklogInspector(1, this.dependencies.clock, Infinity),
      planItem: (item, previous) =>
        this.planItem(item, broadcastProfile, previous),
      startProcess: (item, plan) =>
        this.spawnFor(item, this.argumentsFor(item, plan, false)),
      hasLostLogo: (item, plan) => this.hasLostLogo(item, plan),
      startRestart: (rest, plan) => {
        const kept = this.keepDrawableBug(rest, plan);
        const args = this.argumentsFor(rest, kept, false);
        return { plan: kept, process: this.spawnFor(rest, args) };
      },
      startRetry: (item, rest, previous) => {
        const plan = this.planItem(item, broadcastProfile, previous, {
          hardware: null,
          because: "retry",
        });
        const args = this.argumentsFor(rest, plan, false);
        return { plan, process: this.spawnFor(item, args) };
      },
      startStandIn: (item, replaced) =>
        this.startStandIn(item, replaced, broadcastProfile),
      isMediaPresent: this.dependencies.isMediaPresent,
      timers: this.dependencies.timers,
      clock: this.dependencies.clock,
      initialHardwareTimeout: INITIAL_HARDWARE_TIMEOUT,
      itemReadinessTimeoutMs: this.itemReadinessTimeoutMs,
      outputStallTimeoutMs: this.outputStallTimeoutMs,
      preparedOutputLimitBytes: this.preparedOutputLimitBytes,
      encoderEvidence: this.dependencies.encoderEvidence,
      logger: this.dependencies.logger,
    });
  }

  /**
   * Holds the first process unready until its burst backlog is written, so the
   * first viewer's tune answers with all of it (ADR 0018): one keyframe per
   * second of `backlogMs` plus the one it starts on. A process that goes on from
   * a failed one has only what that one left unsent. Without a burst, the first
   * complete packets are enough. The hold limit counts from the session's start,
   * so a software retry never adds a second one.
   */
  private initialReadinessInspector(
    backlogMs: DurationMs,
    plan: PackagingPlan,
    startedAt: TimestampMs,
  ): OutputReadinessInspector {
    if (backlogMs <= 0) return new MpegTsReadinessInspector();
    const holdLimitMs =
      plan.video.encoder === "libx264"
        ? INITIAL_HOLD_LIMIT_MS
        : INITIAL_HARDWARE_HOLD_LIMIT_MS;
    return new MpegTsBacklogInspector(
      Math.floor(backlogMs / 1_000) + 1,
      this.dependencies.clock,
      startedAt + holdLimitMs - this.dependencies.clock.now(),
    );
  }

  /**
   * Plans one item and logs the plan with its reasons before its FFmpeg
   * process, so a log explains every picture aired; a software retry logs a
   * second one. An item with none before it is its session's first. A bug whose
   * logo is gone is left out here, because FFmpeg would end over it and the plan
   * would say a logo is drawn.
   */
  private planItem(
    item: SignalPlayoutItem,
    profile: BroadcastProfile,
    previous: PackagingPlan | undefined,
    encoder = this.currentEncoder(),
  ): PackagingPlan {
    const logoMissing = this.isLogoMissing(item);
    if (logoMissing) this.logMissingLogo(item);
    const planned = logoMissing ? { ...item, stationBug: undefined } : item;
    const plan = planPackaging(planned, {
      profile,
      encoder,
      startsSession: previous === undefined,
      previous,
    });
    this.logPlan(item, plan);
    return plan;
  }

  /**
   * The plan an item starts again on: its own, unless it draws a logo that is gone
   * since, which would end the new process and cost the rest of the program.
   */
  private keepDrawableBug(
    item: SignalPlayoutItem,
    plan: PackagingPlan,
  ): PackagingPlan {
    if (!this.hasLostLogo(item, plan)) return plan;
    this.logMissingLogo(item);
    const bugless = withoutStationBug(plan);
    this.logPlan(item, bugless);
    return bugless;
  }

  /** Whether a plan draws a logo that is gone since it was made. */
  private hasLostLogo(item: SignalPlayoutItem, plan: PackagingPlan): boolean {
    return plan.stationBug !== undefined && this.isLogoMissing(item);
  }

  /** Whether an item carries a bug that cannot be drawn. */
  private isLogoMissing(item: SignalPlayoutItem): boolean {
    if (item.kind === "off_air" || item.stationBug === undefined) return false;
    const isPresent = this.dependencies.isLogoPresent ?? isReadable;
    return !isPresent(item.stationBug.logoPath);
  }

  /** Says why a program airs without its bug, never where the logo was. */
  private logMissingLogo(item: SignalPlayoutItem): void {
    this.dependencies.logger.warn("station_logo_missing", itemContext(item));
  }

  /** Logs a plan under the item it airs for, never its media path. */
  private logPlan(item: SignalPlayoutItem, plan: PackagingPlan): void {
    this.dependencies.logger.info("signal_item_planned", {
      ...itemContext(item),
      ...plan,
    });
  }

  /** Encodes in software for a server that never looks for a graphics chip. */
  private currentEncoder(): CurrentEncoder {
    return this.dependencies.currentEncoder?.() ?? SOFTWARE_ENCODER;
  }

  /**
   * Starts the offline card, planned as the off-air interval it is following
   * the item it replaces: it keeps that picture's size and rate, but never its
   * hardware encoder, which may be what failed. Its plan is logged under that
   * item, as a software retry's is.
   */
  private startStandIn(
    item: SignalPlayoutItem,
    replaced: PackagingPlan,
    profile: BroadcastProfile,
  ): PlannedProcess {
    const card = standInCard(item);
    const plan = planPackaging(card, {
      profile,
      encoder: this.currentEncoder(),
      startsSession: false,
      previous: replaced,
    });
    this.logPlan(item, plan);
    return {
      plan,
      process: this.spawnFor(item, this.argumentsFor(card, plan, false)),
    };
  }

  /** Builds one item's argv with this packager's rendering options. */
  private argumentsFor(
    item: SignalPlayoutItem,
    plan: PackagingPlan,
    startsSession: boolean,
  ): readonly string[] {
    return buildFfmpegArguments(item, plan, {
      fontFile: this.dependencies.offAirFontFile,
      hasCatchUpRate: this.dependencies.hasCatchUpRate,
      startsSession,
      // Read here, at the spawn, so a software retry makes up for the time its
      // failed attempt took. Off-air time has no media to read ahead.
      ...(item.kind === "program" && {
        leadMs: item.airsAt - this.dependencies.clock.now(),
      }),
    });
  }

  /**
   * Starts one FFmpeg process for an item, whose normal exit remains internal
   * to its session. Callers build the argv first, which validates the item,
   * so an invalid one is refused before anything is spawned.
   */
  private spawnFor(
    item: SignalPlayoutItem,
    args: readonly string[],
  ): FfmpegProcess {
    const process = FfmpegProcess.start({
      args,
      spawner: this.dependencies.spawner,
      timers: this.dependencies.timers,
      logger: this.dependencies.logger,
      ffmpegPath: this.dependencies.ffmpegPath,
      terminationGraceMs: this.dependencies.terminationGraceMs,
      diagnosticContext: itemContext(item),
      redactions: privatePaths(item),
    });
    this.dependencies.logger.info("ffmpeg_process_started", itemContext(item));
    return process;
  }
}

/**
 * The paths FFmpeg may name in its messages, which logs must never carry. An
 * error in the filters quotes the logo's as the filters spell it.
 */
function privatePaths(item: SignalPlayoutItem): string[] {
  if (item.kind === "off_air") return [];
  const logoPath = item.stationBug?.logoPath;
  return logoPath === undefined
    ? [item.mediaPath]
    : [item.mediaPath, logoPath, escapeFilterValue(logoPath)];
}

/** Any error counts as missing, because a program without its bug still airs. */
function isReadable(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}
