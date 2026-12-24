import { JOIN_BACKLOG_MS } from "../join-backlog.js";
import {
  AUDIO_PID,
  MPEG_TS_PACKET_BYTES,
  PAT_PID,
  packetPid,
  startsAlignedPacketRun,
  startsPesPacket,
  startsVideoKeyframe,
  VIDEO_PID,
} from "./mpeg-ts-packet-run.js";

// The packager's GOP is one second (`-g 30` at 30 fps), so each keyframe back
// from the newest adds about a second of replay.
const JOIN_BACKLOG_KEYFRAMES = JOIN_BACKLOG_MS / 1_000;

/** One keyframe a viewer could start on. */
interface JoinPoint {
  /** Where the program tables before the keyframe start. */
  offset: number;
  /**
   * Whether sound follows before the next keyframe. Only sound after a second
   * frame counts: until that frame ends the first one, mpegts.js has no
   * picture yet and throws sound away.
   */
  hasSound: boolean;
}

/**
 * Finds where a joining viewer's replay starts: the PAT before the video
 * keyframe about the join backlog behind the newest output, or before the
 * oldest retained keyframe when less is retained. Starting at a PAT gives
 * the viewer program tables first; starting at a keyframe means nothing it
 * receives is undecodable, and the backlog fills Plex's buffer at once.
 *
 * A program can end a few frames after a keyframe, before any sound. A
 * browser that starts there holds those frames until the next program's
 * sound arrives, then decodes them at that program's picture size and fails.
 * Such a viewer starts one keyframe earlier, or one later when that keyframe
 * is the oldest retained. It never moves further, so a program whose sound
 * ends long before its picture cannot stretch the backlog.
 */
export function findMpegTsJoinPoint(retained: Buffer): number | undefined {
  const joinPoints = keyframeJoinPoints(retained);
  const index = Math.max(0, joinPoints.length - JOIN_BACKLOG_KEYFRAMES);
  const chosen = joinPoints[index];
  if (chosen === undefined || chosen.hasSound) return chosen?.offset;
  return (joinPoints[index - 1] ?? joinPoints[index + 1] ?? chosen).offset;
}

/**
 * Lists, oldest first, the newest PAT before each complete video keyframe
 * packet. Retention drops its oldest bytes mid-packet, so the walk first
 * aligns on a run of sync bytes, then realigns wherever one is missing.
 */
function keyframeJoinPoints(retained: Buffer): JoinPoint[] {
  const joinPoints: JoinPoint[] = [];
  let lastPat: number | undefined;
  let newest: JoinPoint | undefined;
  let hasSecondFrame = false;
  let offset = nextAlignedOffset(retained, 0);
  while (offset + MPEG_TS_PACKET_BYTES <= retained.byteLength) {
    if (retained[offset] !== 0x47) {
      offset = nextAlignedOffset(retained, offset + 1);
      continue;
    }
    const pid = packetPid(retained, offset);
    if (pid === PAT_PID) lastPat = offset;
    else if (lastPat !== undefined && startsVideoKeyframe(retained, offset)) {
      newest = { offset: lastPat, hasSound: false };
      joinPoints.push(newest);
      hasSecondFrame = false;
    } else if (newest !== undefined && startsPesPacket(retained, offset)) {
      if (pid === VIDEO_PID) hasSecondFrame = true;
      else if (pid === AUDIO_PID && hasSecondFrame) newest.hasSound = true;
    }
    offset += MPEG_TS_PACKET_BYTES;
  }
  return joinPoints;
}

/** Finds the first offset from `from` that starts a run of aligned packets. */
function nextAlignedOffset(retained: Buffer, from: number): number {
  for (let offset = from; offset < retained.byteLength; offset += 1) {
    if (startsAlignedPacketRun(retained, offset)) return offset;
  }
  return retained.byteLength;
}
