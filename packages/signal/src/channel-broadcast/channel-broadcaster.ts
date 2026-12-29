import type { Readable } from "node:stream";

import {
  assertPositiveSafeInteger,
  isNonNegativeSafeInteger,
  OutputTail,
} from "@krazitv/process";

import { ChannelBroadcastSubscription } from "./channel-broadcast-subscription.js";

/**
 * How far back a replay reaches: `start` is the oldest retained point a viewer
 * can join at, `backlog` the one about the join backlog behind the newest output.
 */
export type ReplayReach = "start" | "backlog";

/** Finds where a joining viewer's replay starts in what is retained, if anywhere. */
export type FindJoinPoint = (
  retainedBytes: Buffer,
  reach: ReplayReach,
) => number | undefined;

type ChannelBroadcasterOptions = {
  subscriberBufferLimitBytes: number;
  retentionLimitBytes: number;
  /** Isolates format-specific initialization rules from viewer lifecycle. */
  findJoinPoint: FindJoinPoint;
};

/**
 * Drains one channel source continuously and fans it out to independently
 * bounded subscriber streams. Subscriber backpressure never reaches source.
 */
export class ChannelBroadcaster {
  private readonly subscribers = new Set<ChannelBroadcastSubscription>();
  /** Bounds the memory reserved for startup and late joins. */
  private readonly retained: OutputTail;
  /**
   * The viewers who waited for the broadcast to start get all of it: output
   * can arrive between the backlog they waited for and their joining, and must
   * not cost them its beginning (ADR 0018).
   */
  private replayReach: ReplayReach = "start";
  /** Kept after they leave, so the next viewer does not count as a first one. */
  private hasHadSubscriber = false;
  private sourceFinished = false;

  /** Attaches immediately so startup output cannot block or disappear. */
  constructor(
    source: Readable,
    private readonly options: ChannelBroadcasterOptions,
  ) {
    assertPositiveSafeInteger(
      options.subscriberBufferLimitBytes,
      "subscriberBufferLimitBytes",
    );
    assertPositiveSafeInteger(
      options.retentionLimitBytes,
      "retentionLimitBytes",
    );
    this.retained = new OutputTail(options.retentionLimitBytes);

    source.on("data", (chunk: Buffer | Uint8Array | string) => {
      this.acceptChunk(toBuffer(chunk));
    });
    source.once("end", () => this.finishSource("source_ended"));
    source.once("error", () => this.finishSource("source_failed"));
    source.once("close", () => {
      if (!this.sourceFinished) this.finishSource("source_failed");
    });
  }

  /** Exposes viewer count for worker lifecycle decisions. */
  get subscriberCount(): number {
    return this.subscribers.size;
  }

  /** Exposes retained usage so configured memory bounds are observable. */
  get retainedByteCount(): number {
    return this.retained.byteLength;
  }

  /** Reports when the retained window can initialize a new viewer. */
  get hasJoinableInitialization(): boolean {
    return this.findJoinableReplay() !== undefined;
  }

  /** Creates a viewer only when replay can begin at a valid initialization point. */
  trySubscribe(): ChannelBroadcastSubscription | undefined {
    if (this.sourceFinished) return undefined;

    const replay = this.findJoinableReplay();
    if (replay === undefined) return undefined;

    const subscription = new ChannelBroadcastSubscription(
      this.options.subscriberBufferLimitBytes,
      (closedSubscription) => {
        this.subscribers.delete(closedSubscription);
      },
    );
    this.subscribers.add(subscription);
    this.hasHadSubscriber = true;
    if (replay.byteLength > 0) subscription.enqueue(replay);
    return subscription;
  }

  /** Keeps retention and every healthy viewer aligned to one channel signal. */
  private acceptChunk(chunk: Buffer): void {
    if (this.sourceFinished || chunk.byteLength === 0) return;

    if (this.hasHadSubscriber) this.replayReach = "backlog";
    this.retained.append(chunk);
    for (const subscriber of [...this.subscribers]) {
      subscriber.enqueue(chunk);
    }
  }

  /** Keeps stream-format knowledge behind the injected compatibility strategy. */
  private findJoinableReplay(): Buffer | undefined {
    const retained = this.retained.bytes();
    const offset = this.options.findJoinPoint(retained, this.replayReach);
    if (offset === undefined) return undefined;
    if (!isNonNegativeSafeInteger(offset) || offset > retained.byteLength) {
      throw new RangeError(
        "findJoinPoint returned an offset outside the retained byte window",
      );
    }

    const replay = retained.subarray(offset);
    if (replay.byteLength > this.options.subscriberBufferLimitBytes) {
      return undefined;
    }

    return replay;
  }

  /** Ends all viewers together when their single shared source terminates. */
  private finishSource(reason: "source_ended" | "source_failed"): void {
    if (this.sourceFinished) return;
    this.sourceFinished = true;

    for (const subscriber of [...this.subscribers]) {
      if (reason === "source_ended") subscriber.sourceEnded();
      else subscriber.sourceFailed();
    }
  }
}

/** Normalizes Node stream chunk shapes at the broadcaster boundary. */
const toBuffer = (chunk: Buffer | Uint8Array | string): Buffer => {
  if (Buffer.isBuffer(chunk)) return chunk;
  return Buffer.from(chunk);
};
