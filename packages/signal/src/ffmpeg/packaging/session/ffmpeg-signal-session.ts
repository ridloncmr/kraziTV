import type { Readable } from "node:stream";

import { packagingStoppedError } from "../../../errors.js";
import type {
  ItemFailure,
  RunningBroadcast,
  SignalPlayoutItem,
  SignalPreparation,
  SignalSession,
} from "../../../signal-packager/contracts.js";
import type { PackagingPlan } from "../../../krazi-morph/contracts.js";
import type { DurationMs } from "../../../runtime/clock.js";
import { Deferred } from "../../../runtime/deferred.js";
import { RetryableAttempt } from "../../../runtime/retryable-attempt.js";
import { MpegTsRejoinGate } from "../../mpeg-ts/mpeg-ts-rejoin-gate.js";
import type { OutputReadinessInspector } from "../../contracts.js";
import type { FfmpegProcess } from "../../process/ffmpeg-process.js";
import type {
  FfmpegSignalSessionOptions,
  PlannedProcess,
} from "./contracts.js";
import { FfmpegSignalPreparation } from "./ffmpeg-signal-preparation.js";
import { HeldOutput } from "./held-output.js";
import { failureSummary, itemContext } from "./item-log-context.js";
import { ItemAirtime } from "./item-airtime.js";
import { isItemMediaPresent } from "./media-check.js";
import { nextRestart } from "./next-restart.js";
import {
  isCrash,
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
import { isWorthRestarting, restartedItem } from "./restarted-item.js";
import { SessionOutput } from "./session-output.js";

/** The next item, held from its prepare until its commit or discard. */
type PreparedItem = {
  handle: FfmpegSignalPreparation;
  /** Its process, or the software retry or stand-in that took that one's place. */
  binding: ProcessBinding;
  /** The item as that process was asked for it, shortened by what the output is behind. */
  sent: SignalPlayoutItem;
};

/** One started process, what it is to its item, and how it reaches the broadcast. */
type AttachOptions = PlannedProcess & {
  item: SignalPlayoutItem;
  role: ProcessRole;
  /** Why a stand-in covers its item. */
  covers?: ItemFailure | undefined;
  /** How many restarts in a row led to it. */
  restartsInARow?: number;
  /** Whether its output is held for a commit instead of airing at once. */
  prepared?: boolean;
  /** Judges its readiness; unset judges it as any prepared process. */
  inspector?: OutputReadinessInspector;
};

/** The rest of an item that crashed or lost its logo, and which restart in a row starts it. */
type PlannedRestart = { rest: SignalPlayoutItem; restartsInARow: number };

/** Logged when an item that crashed or lost its logo starts again, whether or not it had aired. */
const RESTARTED = "signal_item_restarted";

/** Owns one stable output while sequential FFmpeg processes serve its items. */
export class FfmpegSignalSession implements SignalSession {
  readonly output: Readable;
  readonly ready: Promise<void>;
  readonly completion: Promise<void>;
  private readonly packetOutput: SessionOutput;
  private readonly bindings = new Map<FfmpegProcess, ProcessBinding>();
  /** Decides when an item whose process ended needs a card. */
  private readonly airtime: ItemAirtime;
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
  /** A stalled or restarted item behind its stand-in, which airs once it writes. */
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
    this.packetOutput = new SessionOutput(options.clock);
    this.output = this.packetOutput.stream;
    this.airtime = new ItemAirtime(options.outputStallTimeoutMs);
    this.ready = this.readiness.promise;
    this.completion = this.outcome.promise;
    void this.ready.catch(() => undefined);
    void this.completion.catch(() => undefined);
    this.active = this.attach({
      process,
      plan: initialPlan,
      item: initialItem,
      role: "item",
      inspector: this.initialInspector(initialItem, initialPlan),
    });
  }

  /**
   * Starts the next item's FFmpeg process now and holds its output until the
   * commit (ADR 0016), so a commit at a boundary known a lead ahead switches
   * to a process already producing packets. Resolves as soon as the process is
   * started: readiness is observed while the output is held. A hardware
   * process that fails or stays silent before its commit is replaced once by a
   * software one under the same preparation (ADR 0023), and one that crashes, or
   * loses its logo, in software is started again once; after that, a stand-in is
   * held for that commit instead. A program whose media cannot be read prepares
   * its stand-in instead of FFmpeg (ADR 0020), so even that boundary is seamless.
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
    const sent = this.airtime.shorten(item);
    const started = present
      ? { process: this.options.startProcess(sent, plan), plan }
      : this.options.startStandIn(sent, plan);
    const prepared: PreparedItem = {
      handle: new FfmpegSignalPreparation(this, item),
      binding: this.attach({
        ...started,
        item,
        role: present ? "item" : "stand_in",
        covers: present ? undefined : { code: "media_unavailable" },
        prepared: true,
      }),
      sent,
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
   * by now; if that could not start, or failed too, another is tried here
   * (ADR 0020), so the boundary still lands. An item still set aside has lost
   * its airtime and is stopped.
   */
  commitPreparation(preparation: FfmpegSignalPreparation): void {
    this.assertRunning();
    const { binding, sent } = this.currentPreparation(preparation);
    this.preparation = undefined;

    // After a card the viewer has waited long enough: a next item that is not
    // open yet either gets its own card at once, or a break of short clips on a
    // mount that went away would end each one before its card (ADR 0020).
    const silentMs =
      this.active.role === "stand_in"
        ? this.options.outputStallTimeoutMs
        : this.silentMs();
    const coveredUntil =
      this.active.role === "stand_in" && this.active.usableOutputSeen
        ? this.options.clock.now()
        : undefined;
    // The previous process's finished packets go out before anything new.
    // The set-aside item is forgotten before it is retired, because retiring
    // flushes its finished packets into its rejoin gate, which must not
    // bring it back now that its airtime is over.
    this.active.retire();
    const suspended = this.suspended;
    this.suspended = undefined;
    suspended?.retire();
    const { endMs } = this.packetOutput;
    this.airtime.start(binding.item, sent, endMs, coveredUntil);
    if (binding.failure === undefined) {
      this.active = binding;
      this.packetOutput.splice();
      binding.commit(this.packetOutput, silentMs);
      if (!this.bindings.has(binding.process)) this.watchEndedItem(binding);
    } else {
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
    await prepared.binding.release();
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
    restartsInARow,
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
      restartsInARow,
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
   * Before its commit, a failed process is stopped and what replaces it is held
   * in its place at once, while the airing item plays on: the item again when
   * that may work, or else a stand-in, which then has the time left to the
   * boundary to start (ADR 0020). A discarded preparation reports nothing. A
   * process already replaced on the air matters only when it crashed or its
   * logo is gone, and its item can be restarted. No failure matters once the session is ending.
   */
  private itemFailed(binding: ProcessBinding, error: unknown): void {
    if (binding.committed) {
      if (this.ending) return;
      if (binding === this.active) this.airingFailed(binding, error);
      else this.restartCovered(binding, error);
      return;
    }
    if (binding.discarded || binding.failure !== undefined) return;
    binding.failure = error;
    binding.retire();
    if (!this.startOver(binding, error)) this.holdStandIn(binding, error);
  }

  /**
   * Replaces a process that failed while it fed the broadcast. A stand-in that
   * crashed is followed by another, and one that failed otherwise ends the
   * session. An item that never reached the viewers starts over. One that will
   * be restarted gets its card at once; any other keeps the air while what it
   * sent still plays, because a card sooner than that puts the viewer behind
   * the schedule for good (ADR 0020).
   */
  private airingFailed(binding: ProcessBinding, error: unknown): void {
    // Its finished packets go out first, so every position below counts them.
    binding.retire();
    binding.airedMs += this.packetOutput.sinceSpliceMs;
    if (!this.packetOutput.isJoinable) {
      this.airtime.startFirstItemOver(this.packetOutput.endMs);
    }
    if (binding.role === "stand_in") {
      const restartsInARow = nextRestart(binding, isCrash(error));
      if (restartsInARow === undefined) this.fail(error);
      else this.replaceWithStandIn(binding, error, { restartsInARow });
      return;
    }
    if (this.startOver(binding, error)) return;
    const restart = this.planRestart(binding, error);
    if (restart === undefined) {
      const delayMs = this.cardDelayMs(binding);
      if (delayMs !== undefined && delayMs > 0) {
        binding.outlast(delayMs, error);
        return;
      }
    }
    this.replaceWithStandIn(binding, error);
    if (restart !== undefined) this.startBehindCard(binding, restart);
  }

  /**
   * Puts a held stand-in where a prepared item failed, under the same
   * preparation, so its start is over by the commit whenever the failure left
   * time for it. A stand-in that fails or cannot start is left for the commit,
   * which tries once more.
   */
  private holdStandIn(failed: ProcessBinding, error: unknown): void {
    const { preparation } = this;
    if (preparation?.binding !== failed || this.ending) return;
    if (failed.role === "stand_in") return;
    try {
      preparation.binding = this.startStandIn(
        failed,
        error,
        { prepared: true },
        preparation.sent,
      );
    } catch {
      // The FFmpeg process logged why it could not start.
    }
  }

  /**
   * Starts an item over that failed before it aired: in software when it failed
   * on hardware (ADR 0023), or as it was, once, when it crashed or its logo is gone
   * (ADR 0020). It
   * takes the failed process's place under the same preparation, from the item's
   * beginning, since nothing held was sent. In a session not ready yet it goes on
   * where the failed one's output ended, when that holds a picture its first
   * viewer can start on, and sends the rest of the backlog. A held one never waits to see whether
   * time is left: one not open at its commit is only late, and is watched like
   * any other. Answers false when the failure stands: the item was on air, may
   * not or could not start again, or the session is ending.
   */
  private startOver(failed: ProcessBinding, error: unknown): boolean {
    const aired = failed.prepared ? failed.committed : this.readiness.isSettled;
    if (aired || failed.role === "stand_in" || this.ending) return false;
    const { item, plan, usesHardware } = failed;
    if (
      !usesHardware &&
      (!this.mayStartAgain(failed, error) || failed.role === "restart")
    ) {
      return false;
    }
    const prepared = failed.prepared ? this.preparation : undefined;
    const rest = prepared?.sent ?? this.restOf(item);
    this.options.logger.warn(
      usesHardware ? "signal_item_retried_in_software" : RESTARTED,
      { ...failed.context, ...failureSummary(error) },
    );
    let started: PlannedProcess;
    try {
      started = usesHardware
        ? this.options.startRetry(item, rest, prepared && this.active.plan)
        : this.options.startRestart(rest, plan);
    } catch {
      // The FFmpeg process logged why; the item's own failure still stands.
      return false;
    }
    const attached: AttachOptions = {
      ...started,
      item,
      role: usesHardware ? "retry" : "restart",
      restartsInARow: usesHardware ? 0 : 1,
    };
    if (prepared !== undefined) {
      prepared.binding = this.attach({ ...attached, prepared: true });
      return true;
    }
    this.packetOutput.splice();
    this.active = this.attach({
      ...attached,
      inspector: this.initialInspector(item, started.plan),
    });
    return true;
  }

  /**
   * Restarts an item that fell silent on the air, once its process turns out to
   * have crashed or lost its logo.
   */
  private restartCovered(crashed: ProcessBinding, error: unknown): void {
    const { active } = this;
    if (active.role !== "stand_in" || active.item !== crashed.item) return;
    const restart = this.planRestart(crashed, error);
    if (restart !== undefined) this.startBehindCard(crashed, restart);
  }

  /**
   * Whether starting an item again could help: its process crashed, or it ended
   * over a logo that is gone, which a restart leaves out.
   */
  private mayStartAgain(
    { item, plan }: ProcessBinding,
    error: unknown,
  ): boolean {
    return isCrash(error) || this.options.hasLostLogo(item, plan);
  }

  /**
   * What to start again of an item whose process crashed or lost its logo once it
   * had reached the viewers: the rest of it from where the broadcast has got to, which counts
   * what a card covered. Undefined when a restart would not help (ADR 0020).
   */
  private planRestart(
    crashed: ProcessBinding,
    error: unknown,
  ): PlannedRestart | undefined {
    if (!this.readiness.isSettled) return undefined;
    const restartsInARow = nextRestart(
      crashed,
      this.mayStartAgain(crashed, error),
    );
    if (restartsInARow === undefined) return undefined;
    const rest = this.restOf(crashed.item);
    return isWorthRestarting(rest) ? { rest, restartsInARow } : undefined;
  }

  /** Judges a session's first process by the backlog its first viewer has yet to get. */
  private initialInspector(
    item: SignalPlayoutItem,
    plan: PackagingPlan,
  ): OutputReadinessInspector {
    const reachedMs = this.airtime.reachedMs(item, this.packetOutput.endMs);
    return this.options.createInitialReadinessInspector(plan, -reachedMs);
  }

  /** What is left of the item on the air from where the broadcast has got to. */
  private restOf(item: SignalPlayoutItem): SignalPlayoutItem {
    return restartedItem(
      item,
      this.airtime.reachedMs(item, this.packetOutput.endMs),
    );
  }

  /** Runs a restart behind its item's card, to air like a stalled item that recovers. */
  private startBehindCard(
    { item, plan, context }: ProcessBinding,
    { rest, restartsInARow }: PlannedRestart,
  ): void {
    // The card may have failed to start, which ended the session.
    if (this.ending) return;
    this.options.logger.warn(RESTARTED, context);
    let started: PlannedProcess;
    try {
      started = this.options.startRestart(rest, plan);
    } catch {
      // The FFmpeg process logged why; the card airs on.
      return;
    }
    // Bound to the whole item, which every position in it is counted from.
    this.setAside(
      this.attach({ ...started, item, role: "restart", restartsInARow }),
    );
  }

  /** How long the airing item has left the viewer without output, never below none. */
  private silentMs(): DurationMs {
    const since = this.airtime.silentSince(
      this.active.item,
      this.packetOutput.endMs,
      this.packetOutput.lastOutputAt,
    );
    return Math.max(0, this.options.clock.now() - since);
  }

  /** Times the card that follows a process that ended, by what it sent (ADR 0020). */
  private watchEndedItem(binding: ProcessBinding): void {
    const delayMs = this.cardDelayMs(binding);
    if (delayMs !== undefined) binding.stallIn(delayMs);
  }

  /** How long what an ended process sent keeps the viewer supplied without a card. */
  private cardDelayMs({ item }: ProcessBinding): DurationMs | undefined {
    return this.airtime.cardDelayMs(
      item,
      this.packetOutput.endMs,
      this.options.clock.now(),
    );
  }

  /**
   * A stand-in that hangs ends the session, but one that finished gives way to
   * another: a card held since before its item ends that much before the
   * boundary, which may itself be up to 8 s late (ADR 0018). A silent item airs
   * one, hung, finished early, or still opening after its boundary, since only
   * the next commit may end an item's airtime; one whose process still runs is
   * set aside rather than stopped, since a slow read may recover (ADR 0020).
   */
  private itemStalled(binding: ProcessBinding): void {
    if (binding !== this.active) return;
    const running = this.bindings.has(binding.process);
    if (binding.role === "stand_in" && running) {
      this.fail(outputStalled());
      return;
    }
    // Added up, because it may come back and leave again.
    if (running) binding.airedMs += this.packetOutput.sinceSpliceMs;
    const silent = binding.usableOutputSeen
      ? outputStalled()
      : itemReadinessTimeout();
    this.replaceWithStandIn(binding, binding.failure ?? silent, {
      resumable: running,
    });
  }

  /**
   * Airs the offline card in place of an item whose FFmpeg process failed,
   * so one bad file never ends the broadcast signal (ADR 0020). The
   * stand-in runs until the worker's next commit, as the item would have;
   * one that cannot start ends the session. A `resumable` item's process is
   * kept, its output gated until a clean entry point brings it back.
   * `restartsInARow` counts the cards that crashed just before this one.
   */
  private replaceWithStandIn(
    failed: ProcessBinding,
    error: unknown,
    { resumable = false, restartsInARow = 0 } = {},
  ): void {
    if (this.ending) return;
    if (resumable) this.setAside(failed);
    else failed.retire();
    this.airtime.replaceItem();
    try {
      this.active = this.startStandIn(failed, error, { restartsInARow });
      this.packetOutput.splice();
    } catch (cause) {
      this.fail(cause);
    }
  }

  /** Keeps an item's process behind its stand-in until it can cut in cleanly. */
  private setAside(binding: ProcessBinding): void {
    this.suspended = binding;
    binding.setAside(
      new MpegTsRejoinGate((packets) => this.resume(binding, packets)),
    );
  }

  /**
   * Logs why an item cannot air and starts the card that covers it, held for
   * the item's commit when `prepared`. A card following another still gives the
   * item's own reason. It lasts as long as `sent`, which is the whole item once
   * that is on the air. Throws when the card cannot start.
   */
  private startStandIn(
    failed: ProcessBinding,
    error: unknown,
    options: Pick<AttachOptions, "prepared" | "restartsInARow">,
    sent = failed.item,
  ): ProcessBinding {
    const covers = failed.covers ?? failureSummary(error);
    this.options.logger.warn("signal_item_replaced_by_stand_in", {
      ...failed.context,
      ...covers,
    });
    return this.attach({
      ...this.options.startStandIn(sent, failed.plan),
      item: failed.item,
      role: "stand_in",
      covers,
      ...options,
    });
  }

  /**
   * Returns a set-aside item to the broadcast at the clean entry point its
   * gate found, ending the stand-in that covered for it. The item resumes
   * where it froze or was restarted, or begins if it had not opened, so the
   * next commit, still on time, cuts its last seconds at most instead of the
   * viewer losing the rest of it (ADR 0020).
   */
  private resume(binding: ProcessBinding, packets: Buffer): void {
    if (this.suspended !== binding || this.ending) return;
    this.suspended = undefined;
    this.active.retire();
    this.packetOutput.splice();
    this.packetOutput.write(packets);
    binding.rejoin(this.packetOutput);
    this.active = binding;
    this.options.logger.info("signal_item_resumed", binding.context);
  }

  /** Retries process cleanup as a unit while preserving failed handles. */
  private async stopAllProcesses(): Promise<void> {
    await Promise.all(
      [...this.bindings.keys()].map((process) => process.stop()),
    );
    this.packetOutput.end();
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
    for (const binding of this.bindings.values()) binding.retire();
    this.packetOutput.end();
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
