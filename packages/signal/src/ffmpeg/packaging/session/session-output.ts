import { PassThrough, type Readable } from "node:stream";

import type { Clock, DurationMs, TimestampMs } from "../../../runtime/clock.js";
import type { PacketSink } from "../../contracts.js";
import { MpegTsContinuity } from "../../mpeg-ts/mpeg-ts-continuity.js";
import {
  MPEG_TS_PACKET_BYTES,
  startsVideoKeyframe,
} from "../../mpeg-ts/mpeg-ts-packet-run.js";
import { MpegTsTimestamps } from "../../mpeg-ts/mpeg-ts-timestamps.js";

/**
 * The one stream a session's viewers get. Every process's packets reach it
 * here: their timestamps moved onto one forward timeline (ADR 0021), then each
 * stream's counters continued.
 */
export class SessionOutput implements PacketSink {
  private readonly output = new PassThrough();
  private readonly continuity = new MpegTsContinuity(this.output);
  private readonly timestamps = new MpegTsTimestamps({
    write: (packets) => {
      // A splice into an item that never wrote settles with nothing.
      if (packets.byteLength === 0) return;
      this.lastWriteAt = this.clock.now();
      this.joinable ||= hasKeyframe(packets);
      this.continuity.write(packets);
    },
  });
  private lastWriteAt: TimestampMs;
  private splicedAtMs: DurationMs = 0;
  private joinable = false;

  /** Counts silence from now until something is written. */
  constructor(private readonly clock: Clock) {
    this.lastWriteAt = clock.now();
  }

  /** What the worker fans out to its subscribers. */
  get stream(): Readable {
    return this.output;
  }

  /** When the viewers last received anything, or the session's start. */
  get lastOutputAt(): TimestampMs {
    return this.lastWriteAt;
  }

  /**
   * Whether a viewer can start on anything sent so far. They start on a keyframe,
   * so sound sent before the first one never reaches anybody.
   */
  get isJoinable(): boolean {
    return this.joinable;
  }

  /** How much time the output covers so far. */
  get endMs(): DurationMs {
    return this.timestamps.endMs;
  }

  /** How much of that the process now feeding it covers. */
  get sinceSpliceMs(): DurationMs {
    return this.endMs - this.splicedAtMs;
  }

  /** Continues the stream with a process's packets, which are rewritten in place. */
  write(packets: Buffer): void {
    this.timestamps.write(packets);
  }

  /** Marks that a different process feeds the output from here. */
  splice(): void {
    this.timestamps.splice();
    this.splicedAtMs = this.endMs;
  }

  /** Ends the stream for every subscriber. */
  end(): void {
    this.output.end();
  }
}

/** Whether whole packets hold the start of a keyframe. */
function hasKeyframe(packets: Buffer): boolean {
  for (let at = 0; at < packets.byteLength; at += MPEG_TS_PACKET_BYTES) {
    if (startsVideoKeyframe(packets, at)) return true;
  }
  return false;
}
