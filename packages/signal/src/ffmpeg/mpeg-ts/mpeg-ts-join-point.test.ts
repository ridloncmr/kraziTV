import { describe, expect, it } from "vitest";

import { transportPacket } from "../../testing/transport-packet.js";
import { findMpegTsJoinPoint } from "./mpeg-ts-join-point.js";
import { AUDIO_PID, VIDEO_PID } from "./mpeg-ts-packet-run.js";

const packet = (pid: number): Buffer => transportPacket({ pid });
const keyframe = (pid = VIDEO_PID): Buffer =>
  transportPacket({ pid, keyframe: true });

const frame = (): Buffer => transportPacket({ pid: VIDEO_PID, pesStart: true });
const sound = (): Buffer => keyframe(AUDIO_PID);

/** What follows a keyframe until the next one, with the program tables before it. */
const keyframeRun = (...rest: Buffer[]): Buffer =>
  Buffer.concat([packet(0), packet(4096), keyframe(), ...rest]);
/** One second of signal as FFmpeg writes it: PAT, PMT, keyframe, then frames. */
const gop = (): Buffer =>
  keyframeRun(frame(), sound(), frame(), frame(), frame());
const GOP_BYTES = 188 * 8;

/** Where a viewer who tunes to a running broadcast starts. */
const laterJoin = (retained: Buffer): number | undefined =>
  findMpegTsJoinPoint(retained, "backlog");

describe("findMpegTsJoinPoint", () => {
  it("joins at the PAT before a keyframe, past a partial leading packet", () => {
    const retained = Buffer.concat([Buffer.from([1, 2]), packet(256), gop()]);

    expect(laterJoin(retained)).toBe(2 + 188);
  });

  it("replays about the join backlog: ten keyframes behind the newest output", () => {
    const retained = Buffer.concat(Array.from({ length: 12 }, gop));

    expect(laterJoin(retained)).toBe(GOP_BYTES * 2);
  });

  it("replays from the start for a viewer who waited for it", () => {
    const retained = Buffer.concat(Array.from({ length: 12 }, gop));

    expect(findMpegTsJoinPoint(retained, "start")).toBe(0);
  });

  it("replays from the oldest keyframe while less than the backlog is retained", () => {
    const retained = Buffer.concat([
      packet(0),
      packet(VIDEO_PID),
      gop(),
      gop(),
      gop(),
    ]);

    expect(laterJoin(retained)).toBe(188 * 2);
  });

  describe("a program that ends just after a keyframe", () => {
    const signal = (cutShort: Buffer, before: number, after: number) =>
      Buffer.concat([
        ...Array.from({ length: before }, gop),
        cutShort,
        ...Array.from({ length: after }, gop),
      ]);

    it.each([
      ["no sound", keyframeRun(frame(), frame())],
      ["only the keyframe", keyframeRun()],
      [
        "sound only before its second frame",
        keyframeRun(sound(), frame(), frame()),
      ],
      // TV showed the first frame for good: the sound starts where it ends.
      [
        "two frames with sound after the second",
        keyframeRun(sound(), frame(), sound(), sound()),
      ],
      [
        "sound only after its last frame",
        keyframeRun(frame(), frame(), sound()),
      ],
      // TV sometimes kept only the first of these three frames.
      [
        "one frame after its sound",
        keyframeRun(frame(), sound(), frame(), sound()),
      ],
      [
        "one frame after its sound, with four in all",
        keyframeRun(frame(), frame(), sound(), frame()),
      ],
      // The overlap it leaves can round to nothing, which froze TV too.
      [
        "two frames after its sound",
        keyframeRun(frame(), sound(), frame(), sound(), frame()),
      ],
    ])("starts one keyframe earlier when it leaves %s", (_left, cutShort) => {
      expect(laterJoin(signal(cutShort, 3, 9))).toBe(GOP_BYTES * 2);
    });

    it("starts there when three frames still follow its sound", () => {
      const cutShort = keyframeRun(
        frame(),
        sound(),
        frame(),
        sound(),
        frame(),
        frame(),
      );

      expect(laterJoin(signal(cutShort, 3, 9))).toBe(GOP_BYTES * 3);
    });

    it("starts on the next program when nothing earlier is retained", () => {
      const cutShort = keyframeRun(frame());

      expect(laterJoin(signal(cutShort, 0, 3))).toBe(
        cutShort.byteLength,
      );
    });

    it("changes nothing for viewers who start before or after it", () => {
      const cutShort = keyframeRun(frame());

      expect(laterJoin(signal(cutShort, 3, 8))).toBe(GOP_BYTES * 2);
      expect(laterJoin(signal(cutShort, 3, 10))).toBe(
        GOP_BYTES * 3 + cutShort.byteLength,
      );
    });
  });

  it("joins at the only keyframe before its sound arrives", () => {
    expect(laterJoin(keyframeRun(frame()))).toBe(0);
  });

  it("goes back only one keyframe when a program's sound ended long before", () => {
    const silent = Array.from({ length: 12 }, () => keyframeRun(frame()));

    expect(laterJoin(Buffer.concat([gop(), ...silent]))).toBe(
      GOP_BYTES + 188 * 4,
    );
  });

  it("never joins at a PAT whose next keyframe is only audio", () => {
    const retained = Buffer.concat([
      packet(0),
      packet(4096),
      keyframe(AUDIO_PID),
      packet(VIDEO_PID),
      packet(VIDEO_PID),
    ]);

    expect(laterJoin(retained)).toBeUndefined();
  });

  it("realigns after a corrupt sync byte and keeps later join points", () => {
    const corrupt = packet(VIDEO_PID);
    corrupt[0] = 0;
    const retained = Buffer.concat([gop(), corrupt, gop()]);

    expect(laterJoin(retained)).toBe(0);
    expect(laterJoin(retained.subarray(GOP_BYTES))).toBe(188);
  });
});
