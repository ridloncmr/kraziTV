// What a broadcast capture's transport packets say before anything decodes them.
import { expect } from "vitest";

import {
  AUDIO_PID,
  MPEG_TS_PACKET_BYTES,
  packetPid,
  pesTimestampFields,
  readTimestamp,
  VIDEO_PID,
} from "../src/ffmpeg/mpeg-ts/mpeg-ts-packet-run.js";

/**
 * Asserts each stream's continuity counter steps by one with every payload,
 * since a decoder takes any other step for lost packets and drops a frame.
 */
export function expectContinuousCounters(capture: Buffer): void {
  const last = new Map<number, number>();
  const jumps: string[] = [];
  for (let at = 0; at < capture.byteLength; at += MPEG_TS_PACKET_BYTES) {
    const header = capture[at + 3] ?? 0;
    if ((header & 0x10) === 0) continue;
    const pid = packetPid(capture, at);
    const counter = header & 0x0f;
    const previous = last.get(pid);
    if (previous !== undefined && counter !== ((previous + 1) & 0x0f)) {
      jumps.push(`PID ${pid} at byte ${at}: ${previous} to ${counter}`);
    }
    last.set(pid, counter);
  }
  expect([...last.keys()]).toEqual(
    expect.arrayContaining([VIDEO_PID, AUDIO_PID]),
  );
  expect(jumps).toEqual([]);
}

/** What a viewer had left to watch at one instant. */
export interface BufferReading {
  atMs: number;
  bufferedMs: number;
}

/**
 * How much picture a viewer had left just before each delivery, which is when
 * they have least: how far the newest video timestamp they hold is ahead of the
 * time since their first byte. Negative means they ran short. Deliveries pause
 * for seconds before every splice (ADR 0016), so the pause itself says nothing.
 */
export function readBuffer(
  chunks: readonly Buffer[],
  arrivals: readonly number[],
): BufferReading[] {
  const [firstAt = Number.NaN] = arrivals;
  const readings: BufferReading[] = [];
  let first: number | undefined;
  let newest = 0;
  for (const [index, chunk] of chunks.entries()) {
    const atMs = arrivals[index] ?? Number.NaN;
    if (first !== undefined) {
      readings.push({
        atMs,
        bufferedMs: (newest - first) / 90 - (atMs - firstAt),
      });
    }
    // The session writes whole packets, and a chunk is one of its writes.
    expect(chunk.byteLength % MPEG_TS_PACKET_BYTES).toBe(0);
    for (let at = 0; at < chunk.byteLength; at += MPEG_TS_PACKET_BYTES) {
      if (packetPid(chunk, at) !== VIDEO_PID) continue;
      const fields = pesTimestampFields(chunk, at);
      if (fields === undefined) continue;
      const pts = readTimestamp(chunk, fields.ptsAt);
      first ??= pts;
      newest = Math.max(newest, pts);
    }
  }
  return readings;
}

/** The least a viewer had left to watch in any of these readings. */
export function leastBufferedMs(readings: readonly BufferReading[]): number {
  expect(readings.length).toBeGreaterThan(2);
  return Math.min(...readings.map(({ bufferedMs }) => bufferedMs));
}

/**
 * How far behind the schedule a viewer who stays tuned is as each item after the
 * first boundary starts, counted from that boundary: how much later its picture
 * stands in the recording than `boundaries`, which are when items were due.
 * Every item must have been held ready, so nothing arrives just before a boundary.
 */
export function lagAtJoinsMs(
  chunks: readonly Buffer[],
  arrivals: readonly number[],
  boundaries: readonly number[],
): number[] {
  const startsMs = boundaries.map((boundaryAt) => {
    const from = arrivals.findIndex((at) => at >= boundaryAt);
    expect(from).toBeGreaterThan(0);
    for (const chunk of chunks.slice(from)) {
      for (let at = 0; at < chunk.byteLength; at += MPEG_TS_PACKET_BYTES) {
        if (packetPid(chunk, at) !== VIDEO_PID) continue;
        const fields = pesTimestampFields(chunk, at);
        if (fields !== undefined) {
          return readTimestamp(chunk, fields.ptsAt) / 90;
        }
      }
    }
    return Number.NaN;
  });
  const [firstMs = Number.NaN, ...laterMs] = startsMs;
  const [firstAt = Number.NaN, ...laterAt] = boundaries;
  return laterMs.map(
    (startMs, index) =>
      startMs - firstMs - ((laterAt[index] ?? Number.NaN) - firstAt),
  );
}
