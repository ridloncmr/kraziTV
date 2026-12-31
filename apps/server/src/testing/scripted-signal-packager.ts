// Test-only SignalPackager that stands in for FFmpeg at the server boundary.
import { PassThrough } from "node:stream";

import type {
  RunningBroadcast,
  SignalPackager,
  SignalPlayoutItem,
  SignalSession,
} from "@krazitv/signal";

const PACKET_BYTES = 188;

/** Builds one MPEG-TS packet carrying only its sync byte and PID. */
export function transportPacket(pid: number): Buffer {
  const packet = Buffer.alloc(PACKET_BYTES);
  packet[0] = 0x47;
  packet[1] = (pid >> 8) & 0x1f;
  packet[2] = pid & 0xff;
  return packet;
}

/**
 * Builds a video packet starting a keyframe, with the random-access flag
 * FFmpeg sets, because a viewer can only join at a PAT before one.
 */
function videoKeyframePacket(): Buffer {
  const packet = transportPacket(256);
  packet[1] = (packet[1] ?? 0) | 0x40;
  packet[3] = 0x30;
  packet.set([0x01, 0x40, 0x00, 0x00, 0x01], 4);
  return packet;
}

/** A PAT, a video keyframe, and one more packet: the smallest joinable output. */
export const JOINABLE_OUTPUT = Buffer.concat([
  transportPacket(0),
  videoKeyframePacket(),
  transportPacket(256),
]);

/** The plan every scripted item reports, unlike any default so a test can tell it. */
export const SCRIPTED_PLAN: RunningBroadcast["plan"] = {
  canvas: { width: 640, height: 360 },
  frameRate: { num: 25, den: 1 },
  crop: null,
  deinterlace: false,
  video: { encoder: "libx264", preset: "veryfast", crf: 26 },
  audio: { codec: "aac", channels: 2, bitrate: "128k" },
  gainDb: 0,
  reasons: [],
};

/** Describes an item as the real session does: by its identity, never its path. */
function describeItem(item: SignalPlayoutItem): RunningBroadcast["item"] {
  if (item.kind === "off_air") {
    return { kind: "off_air", startsAt: item.startsAt };
  }
  const { kind, scheduleEntryId, mediaItemId, startsAt, sourceFacts } = item;
  return { kind, scheduleEntryId, mediaItemId, startsAt, sourceFacts };
}

/** One started session, exposed so a test can feed it more output. */
export interface ScriptedSession {
  readonly item: SignalPlayoutItem;
  readonly output: PassThrough;
  stopped: boolean;
}

/**
 * Starts sessions that emit joinable output at once, or never become ready
 * when `readiness` is `"never"`, so server tests reach the real manager's
 * readiness and cleanup paths without spawning FFmpeg.
 */
export class ScriptedSignalPackager implements SignalPackager {
  readonly sessions: ScriptedSession[] = [];
  readiness: "ready" | "never" = "ready";
  /** When set, every session stop rejects with it and leaves the session running. */
  stopFailure: Error | undefined;

  /** Records the session and writes joinable output unless told to hang. */
  start(initialItem: SignalPlayoutItem): SignalSession {
    const output = new PassThrough();
    const session: ScriptedSession = {
      item: initialItem,
      output,
      stopped: false,
    };
    this.sessions.push(session);
    let finish!: () => void;
    const completion = new Promise<void>((resolve) => {
      finish = resolve;
    });
    if (this.readiness === "ready") output.write(JOINABLE_OUTPUT);
    let outstanding = false;
    let airing = initialItem;
    return {
      ready:
        this.readiness === "ready" ? Promise.resolve() : new Promise(() => {}),
      completion,
      output,
      // Prepares any item at once, as the real session validates and holds
      // it, with the real contract's limits: one outstanding preparation, none
      // after stop, and one commit or discard each. Committing changes no
      // scripted output; tests read what aired through RecordingSignalPackager.
      prepare: async (item) => {
        if (session.stopped) throw new Error("session stopped");
        if (outstanding) throw new Error("a preparation is outstanding");
        outstanding = true;
        let settled = false;
        const settle = (): void => {
          if (settled || session.stopped) {
            throw new Error("preparation already settled");
          }
          settled = true;
          outstanding = false;
        };
        return {
          commit: () => {
            settle();
            airing = item;
          },
          discard: async () => {
            if (!settled) {
              settled = true;
              outstanding = false;
            }
          },
        };
      },
      describe: () => ({
        item: describeItem(airing),
        plan: SCRIPTED_PLAN,
        standIn: null,
      }),
      stop: async () => {
        if (this.stopFailure !== undefined) throw this.stopFailure;
        session.stopped = true;
        output.end();
        finish();
      },
    };
  }
}
