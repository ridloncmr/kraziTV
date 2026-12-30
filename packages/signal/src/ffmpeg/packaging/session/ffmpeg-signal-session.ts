import { PassThrough, type Readable } from "node:stream";

import { packagingStoppedError, toSignalError } from "../../../errors.js";
import type {
  ItemFailure,
  RunningBroadcast,
  SignalPlayoutItem,
  SignalPreparation,
  SignalSession,
} from "../../../signal-packager/contracts.js";
import type { PackagingPlan } from "../../../krazi-morph/contracts.js";
import type { DurationMs, TimestampMs } from "../../../runtime/clock.js";
import { Deferred } from "../../../runtime/deferred.js";
import { RetryableAttempt } from "../../../runtime/retryable-attempt.js";
import { MpegTsContinuity } from "../../mpeg-ts/mpeg-ts-continuity.js";
import { MpegTsRejoinGate } from "../../mpeg-ts/mpeg-ts-rejoin-gate.js";
import { MpegTsTimestamps } from "../../mpeg-ts/mpeg-ts-timestamps.js";
import type { OutputReadinessInspector } from "../../contracts.js";
import type { FfmpegProcess } from "../../process/ffmpeg-process.js";
import type {
  FfmpegSignalSessionOptions,
  PlannedProcess,
} from "./contracts.js";
import { FfmpegSignalPreparation } from "./ffmpeg-signal-preparation.js";
import { HeldOutput } from "./held-output.js";
import { failureSummary, itemContext } from "./item-log-context.js";
import { isItemMediaPresent } from "./media-check.js";
import {
  itemReadinessTimeout,
  outputStalled,
  preparedOutputOverflow,
} from "./packaging-errors.js";
import {
  ProcessBinding,
  type ProcessBindingEvents,
  type ProcessRole,
} from "./process-binding.js";
import { readinessTimeoutFor } from "./readiness-timeout.js";

/** About what a card's FFmpeg takes to its first output: 0.7 to 1.2 s measured. */
const CARD_START_MS = 1_000;
/** What an item may fall short of its airtime without a card: a few frames. */
const SHORTEST_CARD_MS = 150;
/**
 * The most a card may hold back for items before it that ran over their
 * boundary. Bounded, because a viewer who tuned in since never got that time.
 */
const MAX_CARRIED_MS = 500;

/** The next item, held from its prepare until its commit or discard. */
type PreparedItem = {
  handle: FfmpegSignalPreparation;
  /** Its process, or the software retry or stand-in that took that one's place. */
  binding: ProcessBinding;
};

/** One started process, what it is to its item, and how it reaches the broadcast. */
type AttachOptions = PlannedProcess & {
  item: SignalPlayoutItem;
  role: ProcessRole;
  /** Why a stand-in covers its item. */
  covers?: ItemFailure | undefined;
  /** Whether its output is held for a commit instead of airing at once. */
  prepared?: boolean;
  /** Judges its readiness; unset judges it as any prepared process. */
  inspector?: OutputReadinessInspector;
};

/** Owns one stable output while sequential FFmpeg processes serve its items. */
export class FfmpegSignalSession implements SignalSession {
  readonly output: Readable;
  readonly ready: Promise<void>;
  readonly completion: Promise<void>;
  private readonly sessionOutput = new PassThrough();
  private readonly bindings = new Map<FfmpegProcess, ProcessBinding>();
  private readonly continuity = new MpegTsContinuity(this.sessionOutput);
  /**
   * Where every process's packets reach the output: its timestamps moved
   * onto one forward timeline (ADR 0021), then each stream's counters
   * continued. Each place a different process starts feeding it splices.
   */
  private readonly packetOutput = new MpegTsTimestamps({
    write: (packets) => {
      // A splice into an item that never wrote settles with nothing.
      if (packets.byteLength === 0) return;
      this.lastOutputAt = this.options.clock.now();
      this.continuity.write(packets);
    },
  });
  /** When the viewers last received anything, or the session's start. */
  private lastOutputAt: TimestampMs;
  /**
   * Where the committed item should start on the output's timeline. None for a
   * session's first item, which starts with a backlog, and for off-air time.
   */
  private itemStart: { airsAt: TimestampMs; ms: DurationMs } | undefined;
  /** Settled once by the first process's readiness, or by an end before it. */
  private readonly readiness = new Deferred<void>();
  /** Settled once by a verified stop or the first fatal failure. */
  private readonly outcome = new Deferred<void>();
  private stopping = false;
  private readonly stopAttempt = new RetryableAttempt();
  private active: ProcessBinding;
  private preparation: PreparedItem | undefined;
  /** Set while a prepare waits on its media check, which counts as outstanding. */
  private checkingMedia = false;
  /** A stalled item set aside behind its stand-in, in case it writes again. */
  private suspended: ProcessBinding | undefined;
  /** How the session hears from every process it binds. */
  private readonly bindingEvents: ProcessBindingEvents = {
    onReady: (binding) => this.itemReady(binding),
    onPictureReady: (binding) => this.recordEvidence(binding),
    onExited: (binding) => this.itemExited(binding),
    onFailed: (binding, error) => this.itemFailed(binding, error),
    onStalled: (binding) => this.itemStalled(binding),
  };

  /** Attaches the initial FFmpeg process before exposing the session-owned stream. */
  constructor(
    process: FfmpegProcess,
    initialItem: SignalPlayoutItem,
    initialPlan: PackagingPlan,
    private readonly options: FfmpegSignalSessionOptions,
  ) {
    this.output = this.sessionOutput;
    this.lastOutputAt = options.clock.now();
    this.ready = this.readiness.promise;
    this.completion = this.outcome.promise;
    void this.ready.catch(() => undefined);
    void this.completion.catch(() => undefined);
    this.active = this.attach({
      process,
      plan: initialPlan,
      item: initialItem,
      role: "item",
      inspector: options.createInitialReadinessInspector(initialPlan),
    });
  }

  /**
   * Starts the next item's FFmpeg process now and holds its output until the
   * commit (ADR 0016), so a commit at a boundary known a lead ahead switches
   * to a process already producing packets. Resolves as soon as the process is
   * started: readiness is observed while the output is held. A hardware
   * process that fails or stays silent before its commit is replaced once by a
   * software one under the same preparation (ADR 0023); with no retry left, a
   * stand-in is held for that commit instead. A program whose media cannot be
   * read prepares its stand-in instead of FFmpeg (ADR 0020), so even that
   * boundary is seamless.
   */
  async prepare(item: SignalPlayoutItem): Promise<SignalPreparation> {
    this.assertRunning();
    if (this.preparation !== undefined || this.checkingMedia) {
      throw new Error("Session already has an outstanding preparation");
    }
    this.checkingMedia = true;
    let present: boolean;
    try {
      present = await isItemMediaPresent(item, this.options);
    } finally {
      this.checkingMedia = false;
    }
    this.assertRunning();
    if (!present) {
      this.options.logger.warn("signal_media_missing", itemContext(item));
    }
    const plan = this.options.planItem(item, this.active.plan);
    const started = present
      ? { process: this.options.startProcess(item, plan), plan }
      : this.options.startStandIn(item, plan);
    const prepared: PreparedItem = {
      handle: new FfmpegSignalPreparation(this, item),
      binding: this.attach({
        ...started,
        item,
        role: present ? "item" : "stand_in",
        covers: present ? undefined : { code: "media_unavailable" },
        prepared: true,
      }),
    };
    this.preparation = prepared;
    return prepared.handle;
  }

  /** Answers from the process on air, so a retry, a card, or a recovered item is never misreported. */
  describe(): RunningBroadcast {
    return this.active.describe();
  }

  /** Stops every FFmpeg process and ends the stable output only after verified closure. */
  stop(): Promise<void> {
    return this.stopAttempt.run(() => {
      this.stopping = true;
      this.readiness.reject(packagingStoppedError());
      if (this.preparation !== undefined) {
        void this.preparation.handle.discard().catch(() => undefined);
      }
      this.active.cancelStallWatch();
      for (const binding of this.bindings.values()) {
        binding.cancelReadiness();
      }
      return this.stopAllProcesses();
    });
  }

  /**
   * Makes the prepared process the broadcast's source: the previous process's
   * finished packets go out, then everything the prepared one held, then its
   * live output (ADR 0016). One that already failed is normally a held stand-in
   * by now; if that could not start, another is tried here (ADR 0020), so the
   * boundary still lands. A stalled item still set aside has lost its airtime
   * and is stopped.
   */
  commitPreparation(preparation: FfmpegSignalPreparation): void {
    this.assertRunning();
    const { binding } = this.currentPreparation(preparation);
    this.preparation = undefined;

    // After a card the viewer has waited long enough: a next item that is not
    // open yet either gets its own card at once, or a break of short clips on a
    // mount that went away would end each one before its card (ADR 0020).
    const silentMs =
      this.active.role === "stand_in"
        ? this.options.outputStallTimeoutMs
        : this.options.clock.now() - this.lastOutputAt;
    // The previous process's finished packets go out before anything new.
    // The set-aside item is forgotten before it is retired, because retiring
    // flushes its finished packets into its rejoin gate, which must not
    // bring it back now that its airtime is over.
    this.retire(this.active);
    const suspended = this.suspended;
    this.suspended = undefined;
    // It is off the air already, and may be stuck in a read not even a kill
    // ends, so failing to stop it must not end the broadcast. `stop` retries.
    void suspended?.release(() => undefined);
    if (binding.failure === undefined) {
      this.active = binding;
      this.markItemStart(binding.item);
      this.packetOutput.splice();
      binding.commit(this.packetOutput, silentMs);
      if (!this.bindings.has(binding.process)) this.watchEndedItem(binding);
    } else if (binding.role === "stand_in") {
      const failure = toSignalError(
        binding.failure,
        "packaging_failed",
        "Prepared stand-in failed before its commit",
        binding.context,
      );
      this.fail(failure);
      throw failure;
    } else {
      this.markItemStart(binding.item);
      this.replaceWithStandIn(binding, binding.failure);
    }
    this.options.logger.info("signal_transition_committed", binding.context);
  }

  /**
   * Stops the prepared process and drops what it held. The preparation stays
   * outstanding until the stop succeeds, so a retry can finish it and no
   * second preparation starts meanwhile.
   */
  async discardPreparation(
    preparation: FfmpegSignalPreparation,
  ): Promise<void> {
    const prepared = this.currentPreparation(preparation);
    prepared.binding.discarded = true;
    await prepared.binding.release((error) => {
      throw error;
    });
    if (this.preparation === prepared) this.preparation = undefined;
  }

  /**
   * Binds one FFmpeg process as session-internal. A live process feeds the
   * broadcast; a prepared one's output is held for its commit, and outgrowing
   * its limit ends the session.
   */
  private attach({
    process,
    plan,
    item,
    role,
    covers,
    prepared = false,
    inspector = this.options.createReadinessInspector(),
  }: AttachOptions): ProcessBinding {
    const { options } = this;
    const binding = new ProcessBinding({
      process,
      item,
      plan,
      role,
      covers,
      held: prepared
        ? new HeldOutput(options.preparedOutputLimitBytes, () =>
            this.fail(preparedOutputOverflow()),
          )
        : undefined,
      output: this.packetOutput,
      inspector,
      pictureInspector: options.createPictureInspector(),
      timers: options.timers,
      readinessTimeout: readinessTimeoutFor({ plan, role, prepared }, options),
      stallTimeoutMs: options.outputStallTimeoutMs,
      events: this.bindingEvents,
    });
    this.bindings.set(process, binding);
    return binding;
  }

  /**
   * A live process's first usable output makes the session ready for its
   * first viewer; a prepared one's is only logged, since its commit decides.
   */
  private itemReady(binding: ProcessBinding): void {
    if (binding.prepared) {
      this.options.logger.info("signal_prepared_item_ready", binding.context);
      return;
    }
    if (this.readiness.isSettled) return;
    this.options.logger.info("signal_initial_output_ready", binding.context);
    this.readiness.resolve();
  }

  /**
   * Tells the server a picture proves the graphics chip works, or, from a
   * software retry, that the chip failed on a file it should encode. A file
   * with no picture left sends only silence, which says nothing about either.
   */
  private recordEvidence(binding: ProcessBinding): void {
    if (binding.usesHardware) {
      this.options.encoderEvidence?.recordHardwareReady();
    } else if (binding.role === "retry") {
      this.options.encoderEvidence?.recordSoftwareRetryReady();
    }
  }

  /** Forgets an ended process, which nothing needs to stop or bring back now. */
  private itemExited(binding: ProcessBinding): void {
    this.bindings.delete(binding.process);
    if (binding === this.active) this.watchEndedItem(binding);
    if (this.suspended === binding) this.suspended = undefined;
  }

  /**
   * A failure while the process feeds the broadcast brings in a stand-in,
   * and one of the stand-in itself ends the session; a process already
   * replaced no longer matters, nor does any failure once the session is
   * ending. Before its commit the failed process is stopped and a stand-in is
   * held in its place at once, while the airing item plays on, so the card has
   * the time left to the boundary to start; a discarded preparation reports
   * nothing (ADR 0020). A hardware process that has not aired gets a software
   * retry first (ADR 0023).
   */
  private itemFailed(binding: ProcessBinding, error: unknown): void {
    if (binding.committed) {
      if (binding !== this.active) return;
      if (binding.role === "stand_in") this.fail(error);
      else if (!this.retryInSoftware(binding, error)) {
        this.replaceWithStandIn(binding, error);
      }
      return;
    }
    if (binding.discarded || binding.failure !== undefined) return;
    binding.failure = error;
    void binding.release(() => undefined);
    if (!this.retryInSoftware(binding, error)) {
      this.holdStandIn(binding, error);
    }
  }

  /**
   * Puts a held stand-in where a prepared item failed, under the same
   * preparation, so its start is over by the commit whenever the failure left
   * time for it. A failed stand-in gets none, and one that cannot start leaves
   * the failure for the commit, which tries once more.
   */
  private holdStandIn(failed: ProcessBinding, error: unknown): void {
    const { preparation } = this;
    if (preparation?.binding !== failed || this.ending) return;
    if (failed.role === "stand_in") return;
    try {
      preparation.binding = this.startStandIn(failed, error, true);
    } catch {
      // The FFmpeg process logged why it could not start.
    }
  }

  /**
   * Puts a software process for the same item where a hardware one failed
   * before it aired: under the same preparation, or as the first process of a
   * session not ready yet (ADR 0023). Answers false when the failure stands:
   * the item was on air, already in software, or could not start again, or
   * the session is ending.
   */
  private retryInSoftware(failed: ProcessBinding, error: unknown): boolean {
    const aired = failed.prepared ? failed.committed : this.readiness.isSettled;
    if (aired || !failed.usesHardware || this.ending) return false;
    const prepared = failed.prepared ? this.preparation : undefined;
    this.options.logger.warn("signal_item_retried_in_software", {
      ...failed.context,
      ...failureSummary(error),
    });
    let retry: PlannedProcess;
    try {
      retry = this.options.startRetry(
        failed.item,
        prepared && this.active.plan,
      );
    } catch {
      // The FFmpeg process logged why; the item's own failure still stands.
      return false;
    }
    const attached = { ...retry, item: failed.item, role: "retry" } as const;
    if (prepared !== undefined) {
      prepared.binding = this.attach({ ...attached, prepared: true });
      return true;
    }
    void failed.release(() => undefined);
    this.packetOutput.splice();
    this.active = this.attach({
      ...attached,
      inspector: this.options.createInitialReadinessInspector(retry.plan),
    });
    return true;
  }

  /**
   * Marks where a committed item starts on the timeline. That is the output's
   * end, or a little sooner when the items before it ran over, as a card that
   * was quick to start does: what they ran over then counts as this item's, so
   * a break of cut-off files does not put the viewer further behind with each.
   */
  private markItemStart(item: SignalPlayoutItem): void {
    const endMs = this.packetOutput.endMs;
    const previous = this.itemStart;
    if (item.kind === "off_air") {
      this.itemStart = undefined;
      return;
    }
    const dueMs =
      previous === undefined
        ? endMs
        : previous.ms + item.airsAt - previous.airsAt;
    this.itemStart = {
      airsAt: item.airsAt,
      ms: Math.min(endMs, Math.max(endMs - MAX_CARRIED_MS, dueMs)),
    };
  }

  /**
   * Decides when a process that ended gives way to a card. A file cut off before
   * its cataloged length is covered as what it sent runs out, so its airtime
   * ends at its boundary: sooner puts the viewer behind the schedule for good,
   * and later takes time they never get back (ADR 0020). One that filled its
   * airtime needs a card only if the boundary is late, after the usual silence.
   * A first item, and output with no timestamps, keep that silence alone.
   */
  private watchEndedItem(binding: ProcessBinding): void {
    const { item } = binding;
    if (this.itemStart === undefined || item.kind === "off_air") return;
    const sentMs = this.packetOutput.endMs - this.itemStart.ms;
    if (sentMs <= 0) return;
    const now = this.options.clock.now();
    const runsOutAt = item.airsAt + sentMs;
    const airtimeEndsAt = item.airsAt + item.playDurationMs + item.blackTailMs;
    const cutOff = airtimeEndsAt - Math.max(now, runsOutAt) > SHORTEST_CARD_MS;
    const cardAt = cutOff
      ? runsOutAt - CARD_START_MS
      : Math.max(airtimeEndsAt, now + this.options.outputStallTimeoutMs);
    binding.stallIn(cardAt - now);
  }

  /**
   * A stand-in that hangs ends the session, but one that finished gives way to
   * another: a card held since before its item ends that much before the
   * boundary, which may itself be up to 8 s late (ADR 0018). A silent item airs one, hung, finished
   * early, or still opening after its boundary, since only the next commit may
   * end an item's airtime; one whose process still runs is set aside rather
   * than stopped, since a slow read may recover (ADR 0020).
   */
  private itemStalled(binding: ProcessBinding): void {
    if (binding !== this.active) return;
    const running = this.bindings.has(binding.process);
    if (binding.role === "stand_in" && running) {
      this.fail(outputStalled());
      return;
    }
    this.replaceWithStandIn(
      binding,
      binding.usableOutputSeen ? outputStalled() : itemReadinessTimeout(),
      running,
    );
  }

  /**
   * Airs the offline card in place of an item whose FFmpeg process failed,
   * so one bad file never ends the broadcast signal (ADR 0020). The
   * stand-in runs until the worker's next commit, as the item would have;
   * one that cannot start ends the session. A `resumable` item's process is
   * kept, its output gated until a clean entry point brings it back.
   */
  private replaceWithStandIn(
    failed: ProcessBinding,
    error: unknown,
    resumable = false,
  ): void {
    if (this.ending) return;
    if (resumable) {
      this.suspended = failed;
      failed.setAside(
        new MpegTsRejoinGate((packets) => this.resume(failed, packets)),
      );
    } else {
      void failed.release(() => undefined);
    }
    try {
      this.active = this.startStandIn(failed, error, false);
      this.packetOutput.splice();
    } catch (cause) {
      this.fail(cause);
    }
  }

  /**
   * Logs why an item cannot air and starts the card that covers it, held for
   * the item's commit when `prepared`. A card following another still gives the
   * item's own reason. Throws when the card cannot start.
   */
  private startStandIn(
    failed: ProcessBinding,
    error: unknown,
    prepared: boolean,
  ): ProcessBinding {
    const covers = failed.covers ?? failureSummary(error);
    this.options.logger.warn("signal_item_replaced_by_stand_in", {
      ...failed.context,
      ...covers,
    });
    return this.attach({
      ...this.options.startStandIn(failed.item, failed.plan),
      item: failed.item,
      role: "stand_in",
      covers,
      prepared,
    });
  }

  /**
   * Returns a set-aside item to the broadcast at the clean entry point its
   * gate found, ending the stand-in that covered for it. The item resumes
   * where it froze, or begins if it had not opened, so the next commit, still
   * on time, cuts its last seconds instead of the viewer losing the rest of it
   * (ADR 0020).
   */
  private resume(binding: ProcessBinding, packets: Buffer): void {
    if (this.suspended !== binding || this.ending) return;
    this.suspended = undefined;
    this.retire(this.active);
    this.packetOutput.splice();
    this.packetOutput.write(packets);
    binding.rejoin(this.packetOutput);
    this.active = binding;
    this.options.logger.info("signal_item_resumed", binding.context);
  }

  /**
   * Takes a process off the broadcast for good; a failure to stop it ends
   * the session like any cleanup failure.
   */
  private retire(binding: ProcessBinding): void {
    void binding.release((error) => this.fail(error));
  }

  /** Retries process cleanup as a unit while preserving failed handles. */
  private async stopAllProcesses(): Promise<void> {
    await Promise.all(
      [...this.bindings.keys()].map((process) => process.stop()),
    );
    this.sessionOutput.end();
    if (!this.outcome.isSettled) {
      this.options.logger.info("signal_session_stopped", this.active.context);
      this.outcome.resolve();
    }
  }

  /**
   * Converts any FFmpeg process or commit failure into the session's terminal
   * result. Every process, the prepared one included, comes off the broadcast
   * through `release` like any other transition, so its held output is
   * dropped now and not when it is collected. Releasing comes before the
   * output ends, because detaching the airing process writes its finished
   * packets. A stop that fails changes nothing: the session has already
   * failed. `stop` keeps its own path, since it awaits every stop as one
   * retryable unit.
   */
  private fail(error: unknown): void {
    if (this.ending) return;
    this.readiness.reject(error);
    this.outcome.reject(error);
    for (const binding of this.bindings.values()) {
      void binding.release(() => undefined);
    }
    this.sessionOutput.end();
    this.options.logger.info("signal_session_failed", this.active.context);
  }

  /** Whether a stop or a fatal failure owns the session, so nothing new may start. */
  private get ending(): boolean {
    return this.stopping || this.outcome.isSettled;
  }

  /** Refuses all new work once stop or fatal failure owns the session. */
  private assertRunning(): void {
    if (this.ending) throw packagingStoppedError();
  }

  /** The outstanding preparation this handle names; a stale handle never changes the session. */
  private currentPreparation(
    preparation: FfmpegSignalPreparation,
  ): PreparedItem {
    if (this.preparation?.handle !== preparation) {
      throw new Error("Preparation is not owned by this session");
    }
    return this.preparation;
  }
}
