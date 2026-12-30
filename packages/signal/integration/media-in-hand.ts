// What a viewer holds but has not played, from a capture's timestamps and arrivals.
import {
  AUDIO_PID,
  MPEG_TS_PACKET_BYTES,
  packetPid,
  pesTimestampFields,
  readTimestamp,
  VIDEO_PID,
} from "../src/ffmpeg/mpeg-ts/mpeg-ts-packet-run.js";

const TICKS_PER_MS = 90;

/**
 * The least media in hand between `from` and `to`, for a player that starts on
 * its first chunk: how much picture and sound both cover, less the time since.
 * Zero or less is a freeze. Read just before each chunk, where it is lowest, so
 * delivery may pause for as long as what came before lasts (ADR 0016).
 */
export function leastInHandMs(
  chunks: readonly Buffer[],
  arrivals: readonly number[],
  from: number,
  to: number,
): number {
  const startedAt = arrivals[0] ?? Number.NaN;
  const first = new Map<number, number>();
  const last = new Map<number, number>();
  /** Media received so far, as far as the shorter of the two streams reaches. */
  const receivedMs = (): number =>
    (Math.min(last.get(VIDEO_PID) ?? 0, last.get(AUDIO_PID) ?? 0) -
      Math.min(...first.values())) /
    TICKS_PER_MS;

  let least = Infinity;
  for (const [index, chunk] of chunks.entries()) {
    const at = arrivals[index] ?? Number.NaN;
    if (at >= from && at <= to) {
      least = Math.min(least, receivedMs() - (at - startedAt));
    }
    for (
      let offset = 0;
      offset + MPEG_TS_PACKET_BYTES <= chunk.byteLength;
      offset += MPEG_TS_PACKET_BYTES
    ) {
      const pid = packetPid(chunk, offset);
      if (pid !== VIDEO_PID && pid !== AUDIO_PID) continue;
      const fields = pesTimestampFields(chunk, offset);
      if (fields === undefined) continue;
      const pts = readTimestamp(chunk, fields.ptsAt);
      first.set(pid, Math.min(first.get(pid) ?? pts, pts));
      last.set(pid, Math.max(last.get(pid) ?? pts, pts));
    }
  }
  return least;
}
