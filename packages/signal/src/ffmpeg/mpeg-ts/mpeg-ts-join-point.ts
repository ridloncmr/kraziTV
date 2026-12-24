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
   * Whether picture and sound overlap before the next keyframe: sound follows
   * a second frame, and another frame follows that sound. Until the second
   * frame ends the first one, mpegts.js has no picture yet and throws sound
   * away. Without the later frame, the sound starts only where the picture
   * stops, and where the picture then changes size the browser freezes.
   */
  soundOverlapsPicture: boolean;
}

/**
 * Finds where a joining viewer's replay starts: the PAT before the video
 * keyframe about the join backlog behind the newest output, or before the
 * oldest retained keyframe when less is retained. Starting at a PAT gives
 * the viewer program tables first; starting at a keyframe means nothing it
 * receives is undecodable, and the backlog fills Plex's buffer at once.
 *
 * A program can end a few frames after a keyframe, before its sound overlaps
 * its picture. When the next program has another picture size, a browser that
 * starts there cannot decode those frames, or stays frozen on the first one.
 * Such a viewer starts one keyframe earlier, or one later when that keyframe
 * is the oldest retained. It never moves further, so a program whose sound
 * ends long before its picture cannot stretch the backlog.
 */
export function findMpegTsJoinPoint(retained: Buffer): number | undefined {
  const joinPoints = keyframeJoinPoints(retained);
  const index = Math.max(0, joinPoints.length - JOIN_BACKLOG_KEYFRAMES);
  const chosen = joinPoints[index];
  if (chosen === undefined || chosen.soundOverlapsPicture)
    return chosen?.offset;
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
  let hasSound = false;
  let offset = nextAlignedOffset(retained, 0);
  while (offset + MPEG_TS_PACKET_BYTES <= retained.byteLength) {
    if (retained[offset] !== 0x47) {
      offset = nextAlignedOffset(retained, offset + 1);
      continue;
    }
    const pid = packetPid(retained, offset);
    if (pid === PAT_PID) lastPat = offset;
    else if (lastPat !== undefined && startsVideoKeyframe(retained, offset)) {
      newest = { offset: lastPat, soundOverlapsPicture: false };
      joinPoints.push(newest);
      hasSecondFrame = false;
      hasSound = false;
    } else if (newest !== undefined && startsPesPacket(retained, offset)) {
      if (pid === AUDIO_PID) hasSound ||= hasSecondFrame;
      else if (pid === VIDEO_PID) {
        newest.soundOverlapsPicture ||= hasSound;
        hasSecondFrame = true;
      }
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
