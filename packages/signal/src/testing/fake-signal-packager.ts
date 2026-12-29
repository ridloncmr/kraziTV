import { PassThrough } from "node:stream";

import type { BroadcastProfile } from "../krazi-morph/contracts.js";
import type {
  ItemFailure,
  RunningBroadcast,
  SignalPackager,
  SignalPlayoutItem,
  SignalPreparation,
  SignalSession,
} from "../signal-packager/contracts.js";
import { describeBroadcast } from "../signal-packager/describe-broadcast.js";
import { packagingStoppedError } from "../errors.js";
import { Deferred } from "../runtime/deferred.js";
import { packagingPlan } from "./packaging-plan.js";

type PreparationState = "pending" | "committed" | "discarded";

/** A held next item that enforces the commit-or-discard-once contract. */
export class FakeSignalPreparation implements SignalPreparation {
  private state: PreparationState = "pending";
  private discardWasRequested = false;

  /** Binds the preparation to the session that must accept its outcome. */
  constructor(
    private readonly owner: FakeSignalSession,
    readonly item: SignalPlayoutItem,
  ) {}

  /** Lets the session tell a worker release apart from its own stop cleanup. */
  get discardRequested(): boolean {
    return this.discardWasRequested;
  }

  /** Whether neither outcome has been chosen yet. */
  get pending(): boolean {
    return this.state === "pending";
  }

  /**
   * Refuses a second outcome so a worker that commits twice, or commits what
   * it has begun to discard, fails its test.
   * The state changes before the session is told, as the real preparation's
   * does, so a commit the stopping session refuses still leaves the handle
   * committed and a later discard changes nothing.
   */
  commit(): void {
    if (this.discardWasRequested && this.pending) {
      throw new Error("Preparation is being discarded");
    }
    if (this.state !== "pending") {
      throw new Error(`Preparation was already ${this.state}`);
    }
    this.state = "committed";
    this.owner.commitPreparation(this);
  }

  /** Lets the session's stop observe every release still in flight. */
  discard(): Promise<void> {
    this.discardWasRequested = true;
    return this.owner.trackDiscard(this.release());
  }

  /** Rechecks state after any arranged pause, since another discard may finish meanwhile. */
  private async release(): Promise<void> {
    if (this.state !== "pending") return;
    await this.owner.beforeDiscard();
    if (this.state !== "pending") return;
    this.owner.discardPreparation(this);
    this.state = "discarded";
  }
}

/**
 * A signal session whose readiness, output, and preparation outcomes the test
 * scripts, and which records what the worker committed and discarded.
 */
export class FakeSignalSession implements SignalSession {
  readonly output = new PassThrough();
  readonly committedItems: SignalPlayoutItem[];
  readonly completion: Promise<void>;
  readonly discardedItems: SignalPlayoutItem[] = [];
  readonly prepareCalls: SignalPlayoutItem[] = [];
  stopCalls = 0;
  /** Why a stand-in airs, when a test says one does; the next commit ends it. */
  standIn: ItemFailure | null = null;
  /**
   * Preparations that stop had to release because no caller had asked to. The
   * session tolerates this, but it proves the worker never discarded them.
   */
  unreleasedAtStop = 0;

  private readonly readyState = new Deferred<void>();
  private readonly completionState = new Deferred<void>();
  private currentPreparation?: FakeSignalPreparation;
  private nextPrepareFailure?: { reason: unknown };
  private nextPrepareGate?: Deferred<void>;
  private discardFailures: unknown[] = [];
  private nextDiscardGate?: Deferred<void>;
  /** Set when stop begins; ends in-flight preparation and refuses new work. */
  private stopping = false;
  /** Set only once stop has released everything, so leak checks can trust it. */
  private stopped = false;
  private readonly stopRequested = new Deferred<void>();
  private preparing?: Promise<unknown>;
  private readonly discarding = new Set<Promise<void>>();

  /**
   * Counts the initial item as committed, as a real session airs it at once.
   * Unobserved rejections are absorbed so a test that never awaits them
   * does not crash Node.
   */
  constructor(initialItem: SignalPlayoutItem) {
    this.committedItems = [initialItem];
    this.completion = this.completionState.promise;
    void this.readyState.promise.catch(() => undefined);
    void this.completion.catch(() => undefined);
  }

  /** Settles only through `resolveReady`, `rejectReady`, or stop. */
  get ready(): Promise<void> {
    return this.readyState.promise;
  }

  /** Lets leak assertions prove the session's FFmpeg resources were released. */
  get isStopped(): boolean {
    return this.stopped;
  }

  /** Lets leak assertions prove no prepared item outlived its worker. */
  get hasOutstandingPreparation(): boolean {
    return this.currentPreparation !== undefined;
  }

  /** Honors the stop contract: stopping ends an in-flight preparation. */
  prepare(item: SignalPlayoutItem): Promise<FakeSignalPreparation> {
    const preparing = this.prepareUnlessStopped(item);
    this.preparing = preparing;
    return preparing;
  }

  /**
   * Applies any arranged failure or pause, then rechecks stop, because a stop
   * during the pause must end the preparation rather than hand it out.
   */
  private async prepareUnlessStopped(
    item: SignalPlayoutItem,
  ): Promise<FakeSignalPreparation> {
    if (this.stopping) throw packagingStoppedError();
    if (this.currentPreparation) {
      throw new Error("Session already has an outstanding preparation");
    }
    this.prepareCalls.push(item);
    const failure = this.nextPrepareFailure;
    this.nextPrepareFailure = undefined;
    if (failure) throw failure.reason;
    const gate = this.nextPrepareGate;
    this.nextPrepareGate = undefined;
    if (gate) await Promise.race([gate.promise, this.stopRequested.promise]);
    if (this.stopping) throw packagingStoppedError();
    const preparation = new FakeSignalPreparation(this, item);
    this.currentPreparation = preparation;
    return preparation;
  }

  /** Makes the next preparation reject, as an FFmpeg process that cannot prewarm. */
  failNextPrepare(reason: unknown): void {
    this.nextPrepareFailure = { reason };
  }

  /** Holds the next preparation open until the returned gate resolves. */
  pauseNextPrepare(): Deferred<void> {
    this.nextPrepareGate = new Deferred<void>();
    return this.nextPrepareGate;
  }

  /** Makes the next discard attempts reject, one per queued reason. */
  failDiscards(...reasons: unknown[]): void {
    this.discardFailures.push(...reasons);
  }

  /** Holds the next discard open until the returned gate resolves. */
  pauseNextDiscard(): Deferred<void> {
    this.nextDiscardGate = new Deferred<void>();
    return this.nextDiscardGate;
  }

  /** Applies any arranged discard failure or pause; stop ends the pause. */
  async beforeDiscard(): Promise<void> {
    if (this.discardFailures.length > 0) throw this.discardFailures.shift();
    const gate = this.nextDiscardGate;
    this.nextDiscardGate = undefined;
    if (gate) await Promise.race([gate.promise, this.stopRequested.promise]);
  }

  /** Records a release so stop can settle it before reporting success. */
  trackDiscard(discard: Promise<void>): Promise<void> {
    this.discarding.add(discard);
    void discard
      .finally(() => this.discarding.delete(discard))
      .catch(() => undefined);
    return discard;
  }

  /** Reports usable initial output, the moment a real session would. */
  resolveReady(): void {
    this.readyState.resolve(undefined);
  }

  /**
   * Fails startup; the session also ends, as a real one does when even the
   * stand-in for its first item cannot air.
   */
  rejectReady(reason: unknown): void {
    this.readyState.reject(reason);
    this.completionState.reject(reason);
  }

  /** Feeds the stable output so broadcaster retention and joins can be driven. */
  pushOutput(chunk: string | Uint8Array): void {
    this.output.write(chunk);
  }

  /** Refuses a commit after stop, matching the real session's contract. */
  commitPreparation(preparation: FakeSignalPreparation): void {
    if (this.stopping) throw packagingStoppedError();
    this.assertCurrentPreparation(preparation);
    this.currentPreparation = undefined;
    this.committedItems.push(preparation.item);
    this.standIn = null;
  }

  /** Describes the last committed item on a fixed plan, as nothing is encoded here. */
  describe(): RunningBroadcast {
    const item = this.committedItems.at(-1);
    if (item === undefined) throw new Error("No item was ever committed");
    return describeBroadcast(item, {
      plan: packagingPlan(),
      standIn: this.standIn,
    });
  }

  /** Records the discarded item so tests can assert what never aired. */
  discardPreparation(preparation: FakeSignalPreparation): void {
    this.assertCurrentPreparation(preparation);
    this.currentPreparation = undefined;
    this.discardedItems.push(preparation.item);
  }

  /**
   * Ends in-flight preparation and discards, then releases what remains. A
   * failed release leaves the session unstopped so a later stop can retry it.
   */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopping = true;
    this.stopCalls += 1;
    this.stopRequested.resolve(undefined);
    await this.preparing?.catch(() => undefined);
    if (
      this.currentPreparation?.pending === true &&
      !this.currentPreparation.discardRequested
    ) {
      this.unreleasedAtStop += 1;
    }
    await this.currentPreparation?.discard();
    await Promise.allSettled([...this.discarding]);
    // A commit this stop refused left its handle committed; the real session
    // stops that process with the rest, so nothing stays outstanding.
    if (this.currentPreparation?.pending === false) {
      this.currentPreparation = undefined;
    }
    this.readyState.reject(packagingStoppedError());
    this.output.end();
    this.completionState.resolve(undefined);
    this.stopped = true;
  }

  /** Prevents a stale preparation handle from changing this session. */
  private assertCurrentPreparation(preparation: FakeSignalPreparation): void {
    if (this.currentPreparation !== preparation) {
      throw new Error("Preparation is not owned by this session");
    }
  }
}

/** Starts fake sessions and keeps each one so tests can drive it afterwards. */
export class FakeSignalPackager implements SignalPackager {
  readonly startCalls: SignalPlayoutItem[] = [];
  /** The profile each session was started with, in the order of `startCalls`. */
  readonly startProfiles: BroadcastProfile[] = [];
  readonly sessions: FakeSignalSession[] = [];

  /** Starts synchronously, as the real packager does, and records what it was given. */
  start(
    initialItem: SignalPlayoutItem,
    broadcastProfile: BroadcastProfile,
  ): FakeSignalSession {
    this.startCalls.push(initialItem);
    this.startProfiles.push(broadcastProfile);
    const session = new FakeSignalSession(initialItem);
    this.sessions.push(session);
    return session;
  }
}
