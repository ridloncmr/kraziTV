import type {
  DurationMs,
  ScheduledTask,
  TimerScheduler,
} from "../../../runtime/clock.js";
import type { LogContext } from "../../../runtime/signal-logger.js";
import type { PackagingPlan } from "../../../krazi-morph/contracts.js";
import type {
  ItemFailure,
  RunningBroadcast,
  SignalPlayoutItem,
} from "../../../signal-packager/contracts.js";
import { describeBroadcast } from "../../../signal-packager/describe-broadcast.js";
import type { OutputReadinessInspector, PacketSink } from "../../contracts.js";
import { MpegTsPacketForwarder } from "../../mpeg-ts/mpeg-ts-packet-forwarder.js";
import type { FfmpegProcess } from "../../process/ffmpeg-process.js";
import type { ReadinessTimeout } from "./contracts.js";
import type { HeldOutput } from "./held-output.js";
import { itemContext } from "./item-log-context.js";
import { itemReadinessTimeout, prematureExit } from "./packaging-errors.js";

/**
 * What a binding reports to its session, which decides what each means for
 * the broadcast. The binding stops its own timers before reporting a failure.
 */
export type ProcessBindingEvents = {
  /** The process produced usable output for the first time. */
  onReady(binding: ProcessBinding): void;
  /** A ready process has written a picture too, so its encoder works. */
  onPictureReady(binding: ProcessBinding): void;
  /** The process ended, cleanly or not, so the session no longer owns it. */
  onExited(binding: ProcessBinding): void;
  /** The process failed, exited before usable output, or missed its readiness timeout. */
  onFailed(binding: ProcessBinding, error: unknown): void;
  /** The watched process stayed silent past the stall timeout, before or after usable output. */
  onStalled(binding: ProcessBinding): void;
};

/**
 * What a process is to its item: the first try, the one software retry of a
 * hardware try that never aired (ADR 0023), a restart after a crash (ADR 0020),
 * or the card that covers for it.
 */
export type ProcessRole = "item" | "retry" | "restart" | "stand_in";

/** What a binding needs to forward, judge, and time one FFmpeg process. */
type ProcessBindingOptions = {
  process: FfmpegProcess;
  /** The item it serves, which a stand-in replacing it serves too. */
  item: SignalPlayoutItem;
  /** How the process encodes; for a stand-in, the card's own plan. */
  plan: PackagingPlan;
  role: ProcessRole;
  /** Why a stand-in covers its item; none in any other role. */
  covers?: ItemFailure | undefined;
  /** How many restarts in a row led to it; none for a first process. */
  restartsInARow?: number | undefined;
  /** Where a prepared process's output waits for its commit; none for a live one. */
  held: HeldOutput | undefined;
  /** Where a live process's packets go: the broadcast. */
  output: PacketSink;
  inspector: OutputReadinessInspector;
  /** Decides when the output holds a picture, which sound alone never does. */
  pictureInspector: OutputReadinessInspector;
  timers: TimerScheduler;
  /** None for a process only the worker's startup timeout bounds. */
  readinessTimeout: ReadinessTimeout | undefined;
  /** How long a watched process may stop producing output before it stalls. */
  stallTimeoutMs: number;
  events: ProcessBindingEvents;
};

/**
 * One FFmpeg process the session owns and how its output reaches the
 * session. It owns the process's readiness timers, its stall timer, and
 * whether it has produced usable output; the session decides what a
 * readiness, failure, or stall means while the process airs (ADR 0016,
 * ADR 0020).
 */
export class ProcessBinding {
  readonly process: FfmpegProcess;
  readonly item: SignalPlayoutItem;
  readonly plan: PackagingPlan;
  readonly role: ProcessRole;
  /** Why a stand-in covers its item; none in any other role. */
  readonly covers: ItemFailure | undefined;
  /** How many restarts in a row led to it, none of which aired for long. */
  readonly restartsInARow: number;
  readonly forwarder: MpegTsPacketForwarder;
  readonly context: LogContext;
  /** Whether it started as a preparation, its output held for a commit. */
  readonly prepared: boolean;
  /** Where a prepared process's output waits for its commit; none once live. */
  held: HeldOutput | undefined;
  /** Whether the process feeds the broadcast yet; a prepared one does not. */
  committed: boolean;
  /** Set once the worker discarded the preparation, so a late end means nothing. */
  discarded = false;
  /** Why the process failed before its commit, or before its card is due; the card reports it. */
  failure: unknown;
  /** How much of the broadcast it has carried, each time it was on the air. */
  airedMs: DurationMs = 0;
  /** Whether it ever produced usable output, which tells a stall from a slow start. */
  usableOutputSeen = false;
  /** Whether output still goes through the readiness inspector. */
  private inspecting = true;
  /**
   * Whether the session has asked for silence to be timed. The session must
   * clear it, through cancelStallWatch or release, on every path that takes
   * the binding off the air, or a chunk would arm a stall timer for a binding
   * that no longer airs.
   */
  private watching: boolean;
  private readinessTimer: ScheduledTask | undefined;
  /** Times silence before usable output; the stall timer takes over after it. */
  private silenceTimer: ScheduledTask | undefined;
  private stallTimer: ScheduledTask | undefined;
  private readonly readinessTimeout: ReadinessTimeout | undefined;
  private readonly inspector: OutputReadinessInspector;
  /** None once a picture was reported, or no longer matters. */
  private pictureInspector: OutputReadinessInspector | undefined;
  private readonly timers: TimerScheduler;
  private readonly stallTimeoutMs: number;
  private readonly events: ProcessBindingEvents;

  /**
   * Starts forwarding and inspecting the process's output, and its readiness
   * timers when it has any. A live process is watched for silence from the
   * start; a prepared one only once committed.
   */
  constructor(options: ProcessBindingOptions) {
    this.process = options.process;
    this.item = options.item;
    this.plan = options.plan;
    this.role = options.role;
    this.covers = options.covers;
    this.restartsInARow = options.restartsInARow ?? 0;
    this.held = options.held;
    this.prepared = options.held !== undefined;
    this.committed = !this.prepared;
    this.watching = !this.prepared;
    this.context = itemContext(options.item);
    this.readinessTimeout = options.readinessTimeout;
    this.inspector = options.inspector;
    this.pictureInspector = options.pictureInspector;
    this.timers = options.timers;
    this.stallTimeoutMs = options.stallTimeoutMs;
    this.events = options.events;
    // The forwarder listens first, so each chunk is forwarded before it is judged.
    this.forwarder = new MpegTsPacketForwarder(
      options.process.output,
      options.held ?? options.output,
    );
    options.process.output.on("data", this.observe);
    this.readinessTimer = this.failAfter(options.readinessTimeout?.overallMs);
    this.restartSilenceTimer();
    void options.process.completion.then(
      () => {
        this.exited();
        if (!this.usableOutputSeen) this.fail(prematureExit());
      },
      (error: unknown) => {
        this.exited();
        this.fail(error);
      },
    );
  }

  /** Whether the graphics chip encodes it, which it never does for a card. */
  get usesHardware(): boolean {
    return this.plan.video.encoder !== "libx264";
  }

  /** What the broadcast is while this process feeds it. */
  describe(): RunningBroadcast {
    return describeBroadcast(this.item, {
      plan: this.plan,
      standIn: this.covers ?? null,
    });
  }

  /**
   * Makes a prepared process live: what it held goes to `output`, then
   * everything after. One with nothing usable yet inherits the broadcast's
   * silence so far, `silentMs`, because the viewer has been playing down what
   * they hold since then and not since the boundary (ADR 0020).
   */
  commit(output: PacketSink, silentMs: DurationMs): void {
    this.committed = true;
    this.held?.release(output);
    this.held = undefined;
    this.watching = true;
    this.restartStallTimer(this.usableOutputSeen ? 0 : silentMs);
  }

  /**
   * Counts the process as stalled in `delayMs` instead, for one that ended: the
   * session knows how long what it sent lasts. Does nothing off the air.
   */
  stallIn(delayMs: DurationMs): void {
    this.restartStallTimer(this.stallTimeoutMs - delayMs);
  }

  /**
   * Leaves a failed process on the air for `delayMs`, while what it sent still
   * plays, and then counts it as stalled, for the reason it failed.
   */
  outlast(delayMs: DurationMs, failure: unknown): void {
    this.failure = failure;
    this.watching = true;
    this.stallIn(delayMs);
  }

  /**
   * Hides a stalled process behind its stand-in, sending what it writes to
   * `gate`. It has the rest of its airtime to recover, so no timer runs, but
   * its output is still judged: one that had not opened yet may be ready later.
   */
  setAside(gate: PacketSink): void {
    this.cancelStallWatch();
    this.cancelReadinessTimers();
    this.forwarder.redirect(gate);
  }

  /** Returns a set-aside process to the broadcast, watched for silence again. */
  rejoin(output: PacketSink): void {
    this.forwarder.redirect(output);
    this.watching = true;
    this.restartStallTimer();
  }

  /**
   * Takes the process off the broadcast: its timers stop, its finished
   * packets go out, what it held is dropped, and it is stopped. Rejects when
   * the stop fails, for a caller that retries it. A prepared process that was
   * never committed is killed, because a cut waits for its stop before the next
   * item can start, and on a busy machine FFmpeg's own ending took over a second
   * of the viewer's time.
   */
  release(): Promise<void> {
    this.cancelReadiness();
    this.cancelStallWatch();
    this.pictureInspector = undefined;
    this.forwarder.detach();
    this.held?.discard();
    return this.process.stop({ force: !this.committed });
  }

  /**
   * Releases it for good, whether or not it stops. It may be stuck in a read not
   * even a kill ends, and that must not end a broadcast something else now feeds.
   * The process logs the failure, and the session's `stop` tries again (ADR 0020).
   */
  retire(): void {
    void this.release().catch(() => undefined);
  }

  /** Stops judging readiness, once the process's readiness no longer matters. */
  cancelReadiness(): void {
    this.inspecting = false;
    this.cancelReadinessTimers();
  }

  /** Stops timing silence, once the process no longer airs. */
  cancelStallWatch(): void {
    this.watching = false;
    this.stallTimer?.cancel();
    this.stallTimer = undefined;
  }

  /** Judges readiness from each chunk until it is settled, and restarts the stall timer. */
  private readonly observe = (chunk: Buffer | Uint8Array | string): void => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    if (this.inspecting) {
      if (this.inspector.observe(bytes)) {
        this.usableOutputSeen = true;
        this.cancelReadiness();
        this.events.onReady(this);
      } else {
        this.restartSilenceTimer();
      }
    }
    if (this.pictureInspector?.observe(bytes) && this.usableOutputSeen) {
      this.pictureInspector = undefined;
      this.events.onPictureReady(this);
    }
    this.restartStallTimer();
  };

  /** Stops timing how long readiness takes, whether or not it is still judged. */
  private cancelReadinessTimers(): void {
    this.readinessTimer?.cancel();
    this.readinessTimer = undefined;
    this.silenceTimer?.cancel();
    this.silenceTimer = undefined;
  }

  /** Arms the silence timer afresh, for a process that must keep writing until it is ready. */
  private restartSilenceTimer(): void {
    this.silenceTimer?.cancel();
    this.silenceTimer = this.failAfter(this.readinessTimeout?.silenceMs);
  }

  /** Fails the process as never ready after `ms`, unless cancelled first; no limit arms nothing. */
  private failAfter(ms: number | undefined): ScheduledTask | undefined {
    if (ms === undefined) return undefined;
    return this.timers.setTimeout(() => this.fail(itemReadinessTimeout()), ms);
  }

  /**
   * Arms the stall timer afresh when the process is watched, less any silence
   * the viewer has already had. Before usable output only a prepared item is
   * timed: a session's first process and a stand-in start cold, with nothing
   * better to put in their place, so their readiness timeout bounds them.
   */
  private restartStallTimer(silentMs: DurationMs = 0): void {
    this.stallTimer?.cancel();
    this.stallTimer = undefined;
    const timed =
      this.usableOutputSeen || (this.prepared && this.role !== "stand_in");
    if (!this.watching || !timed) return;
    this.stallTimer = this.timers.setTimeout(
      () => {
        this.stallTimer = undefined;
        this.events.onStalled(this);
      },
      Math.max(0, this.stallTimeoutMs - silentMs),
    );
  }

  /**
   * Stops observing an ended process. Its stall timer keeps running, so media
   * that ends early is caught as silence.
   */
  private exited(): void {
    this.cancelReadiness();
    this.process.output.off("data", this.observe);
    this.events.onExited(this);
  }

  /** Stops every timer and observation before reporting the failure. */
  private fail(error: unknown): void {
    this.cancelReadiness();
    this.cancelStallWatch();
    this.process.output.off("data", this.observe);
    this.events.onFailed(this, error);
  }
}
