import type { ReplayReach } from "../../channel-broadcast/channel-broadcaster.js";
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

// Where the picture changes size, a browser can lose a program's last two
// frames. mpegts.js holds a frame until the next one gives its length, and
// holds another when a network read ends between the two; it then sends both
// after the new size, where the browser cannot decode them. A third frame
// keeps the overlap at least a frame long, because mpegts.js rounds times to
// milliseconds and a shorter overlap can round to none.
const FRAMES_AFTER_SOUND = 3;

/** One keyframe a viewer could start on. */
interface JoinPoint {
  /** Where the program tables before the keyframe start. */
  offset: number;
  /**
   * Whether picture and sound overlap before the next keyframe, even when the
   * browser loses the last frames: sound follows a second frame, and
   * `FRAMES_AFTER_SOUND` frames follow that sound. Until the second frame ends
   * the first one, mpegts.js has no picture yet and throws sound away. With
   * fewer later frames, the sound can start only where the kept picture stops,
   * and the browser freezes there.
   */
  soundOverlapsPicture: boolean;
}

/**
 * Finds where a joining viewer's replay starts: the PAT before the video
 * keyframe about the join backlog behind the newest output, or before the
 * oldest retained keyframe when less is retained. Starting at a PAT gives
 * the viewer program tables first; starting at a keyframe means nothing it
 * receives is undecodable, and the backlog fills Plex's buffer at once. A
 * viewer who waited for the broadcast to start reaches back to its start, so
 * it gets the whole backlog its tune was held for, however much came after.
 *
 * A program can end a few frames after a keyframe, before its sound overlaps
 * its picture. When the next program has another picture size, a browser that
 * starts there cannot decode those frames, or stays frozen on the first one.
 * Such a viewer starts one keyframe earlier, or one later when that keyframe
 * is the oldest retained. It never moves further, so a program whose sound
 * ends long before its picture cannot stretch the backlog.
 */
export function findMpegTsJoinPoint(
  retained: Buffer,
  reach: ReplayReach,
): number | undefined {
  const joinPoints = keyframeJoinPoints(retained);
  const index =
    reach === "start"
      ? 0
      : Math.max(0, joinPoints.length - JOIN_BACKLOG_KEYFRAMES);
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
  let frames = 0;
  let hasSound = false;
  let framesAfterSound = 0;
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
      frames = 1;
      hasSound = false;
      framesAfterSound = 0;
    } else if (newest !== undefined && startsPesPacket(retained, offset)) {
      if (pid === AUDIO_PID) hasSound ||= frames >= 2;
      else if (pid === VIDEO_PID) {
        frames += 1;
        if (hasSound) framesAfterSound += 1;
        newest.soundOverlapsPicture = framesAfterSound >= FRAMES_AFTER_SOUND;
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
