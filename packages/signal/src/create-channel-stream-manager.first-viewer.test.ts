import { describe, expect, it } from "vitest";

import type { ChannelAuthorizationResult } from "./channel-worker/contracts.js";
import { createChannelStreamManager } from "./create-channel-stream-manager.js";
import {
  AUDIO_PID,
  MPEG_TS_PACKET_BYTES,
  PAT_PID,
  startsVideoKeyframe,
  VIDEO_PID,
} from "./ffmpeg/mpeg-ts/mpeg-ts-packet-run.js";
import { FfmpegSignalPackager } from "./ffmpeg/packaging/ffmpeg-signal-packager.js";
import { DEFAULT_BROADCAST_PROFILE } from "./krazi-morph/contracts.js";
import type { CurrentPlayoutResult } from "./playout/contracts.js";
import { Deferred } from "./runtime/deferred.js";
import { FakeClock } from "./testing/fake-clock.js";
import { FakePlayoutProvider } from "./testing/fake-playout-provider.js";
import { FakeProcess, FakeProcessSpawner } from "./testing/fake-process.js";
import { InMemoryTransitionCoordinator } from "./testing/in-memory-transition-coordinator.js";
import { RecordingLogger } from "./testing/recording-logger.js";
import { ScriptedAuthorization } from "./testing/scripted-authorization.js";
import { settlePromises } from "./testing/settle-promises.js";
import { transportPacket } from "./testing/transport-packet.js";

// The real manager, worker, broadcaster, packager, and join point run together
// over one scripted FFmpeg process, because how much of the backlog a first
// viewer gets depends on all of them (ADR 0018).

const CHANNEL = "69";
const NOW = 100_000;

/** A program tuned 15 s in, so its first viewer is owed the whole backlog. */
const joined: CurrentPlayoutResult = {
  status: "current",
  broadcastProfile: DEFAULT_BROADCAST_PROFILE,
  channelId: CHANNEL,
  scheduleRevision: 7,
  evaluatedAt: NOW,
  mediaOffsetMs: 15_000,
  item: {
    kind: "program",
    channelId: CHANNEL,
    scheduleEntryId: "entry-1",
    scheduleRevision: 7,
    mediaItemId: "media-1",
    mediaPath: "/media/movie.mkv",
    hasAudio: true,
    hasVideo: true,
    sourceFacts: null,
    sourceHints: null,
    title: "Movie",
    startsAt: NOW - 15_000,
    endsAt: NOW + 85_000,
    durationMs: 100_000,
    startOffsetMs: 0,
  },
};

/** One second of output, tables first, each packet tagged with its second. */
function secondOfOutput(second: number): Buffer[] {
  const pes = (pid: number, index: number, keyframe = false): Buffer =>
    transportPacket({
      pid,
      keyframe,
      pesStart: true,
      pts: second * 90_000 + index * 3_000,
      fill: second,
    });
  const frames = [1, 2, 3, 4, 5, 6, 7].flatMap((index) => [
    pes(VIDEO_PID, index),
    pes(AUDIO_PID, index),
  ]);
  return [
    transportPacket({ pid: PAT_PID, fill: second }),
    pes(VIDEO_PID, 0, true),
    pes(AUDIO_PID, 0),
    ...frames,
  ];
}

/** Several seconds of output, from second `from` up to but not `to`. */
const secondsOfOutput = (from: number, to: number): Buffer[] =>
  Array.from({ length: to - from }, (_, index) =>
    secondOfOutput(from + index),
  ).flat();

/** Which seconds a viewer's stream starts a keyframe for, in order. */
function keyframeSeconds(received: Buffer): (number | undefined)[] {
  const seconds: (number | undefined)[] = [];
  for (let at = 0; at < received.byteLength; at += MPEG_TS_PACKET_BYTES) {
    if (startsVideoKeyframe(received, at)) {
      seconds.push(received[at + MPEG_TS_PACKET_BYTES - 1]);
    }
  }
  return seconds;
}

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, index) => from + index);

/** Composes the production manager over one scripted FFmpeg process. */
function createHarness(authorization = new ScriptedAuthorization()) {
  const clock = new FakeClock(NOW);
  const logger = new RecordingLogger();
  const child = new FakeProcess();
  const spawner = new FakeProcessSpawner();
  spawner.enqueue(child);
  const playoutProvider = new FakePlayoutProvider();
  playoutProvider.enqueueCurrent(joined);
  playoutProvider.enqueueCurrent(joined);
  const manager = createChannelStreamManager({
    authorization,
    playoutProvider,
    packager: new FfmpegSignalPackager({
      isMediaPresent: async () => true,
      ffmpegPath: "ffmpeg",
      hasCatchUpRate: false,
      spawner,
      clock,
      timers: clock,
      logger,
    }),
    clock,
    timers: clock,
    transitionCoordinator: new InMemoryTransitionCoordinator(clock),
    prepareLeadMs: 3_000,
    startupTimeoutMs: 12_000,
    recoveryTimeoutMs: 8_000,
    subscriberBufferLimitBytes: 32 * 1024 * 1024,
    retentionLimitBytes: 16 * 1024 * 1024,
    idleGraceMs: 5_000,
    logger,
  });

  /** Tunes a viewer in; `seconds` answers which keyframes it has so far. */
  const tune = async () => {
    const { stream } = await manager.subscribe(CHANNEL);
    const received: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => received.push(chunk));
    return {
      seconds: () => keyframeSeconds(Buffer.concat(received)),
      leave: () => stream.destroy(),
    };
  };
  const write = async (packets: readonly Buffer[]) => {
    child.writeStdout(Buffer.concat(packets));
    await settlePromises(5);
  };
  return { clock, tune, write };
}

describe("a first viewer's backlog", () => {
  // The keyframe that completes the backlog can share a read with what follows
  // it, when the server was briefly busy or the picture takes few bytes.
  it.each([
    { read: "only that keyframe", packets: 2 },
    { read: "a later frame", packets: 5 },
    { read: "two more seconds", packets: secondsOfOutput(10, 13).length },
  ])("starts at its beginning when the last read holds $read", async (read) => {
    const { tune, write } = createHarness();
    const tuning = Promise.all([tune(), tune()]);
    await settlePromises(20);

    await write(secondsOfOutput(0, 10));
    const rest = secondsOfOutput(10, 14);
    await write(rest.slice(0, read.packets));
    const viewers = await tuning;
    await write(rest.slice(read.packets));

    for (const { seconds } of viewers) {
      expect(seconds().slice(0, 11)).toEqual(range(0, 11));
    }
  });

  it("starts at its beginning when output arrives before the tune is let in", async () => {
    const atPublication = new Deferred<ChannelAuthorizationResult>();
    const { tune, write } = createHarness(
      ScriptedAuthorization.sequence([
        { status: "enabled", channelId: CHANNEL },
        atPublication.promise,
      ]),
    );
    const tuning = tune();
    await settlePromises(20);

    await write(secondsOfOutput(0, 11));
    await write(secondsOfOutput(11, 14));
    atPublication.resolve({ status: "enabled", channelId: CHANNEL });
    const { seconds } = await tuning;
    await settlePromises(5);

    // The last second is still held back: its frame has not ended.
    expect(seconds().slice(0, 11)).toEqual(range(0, 11));
  });

  it("leaves a later viewer ten seconds behind", async () => {
    const { tune, write } = createHarness();
    const tuning = tune();
    await settlePromises(20);
    await write(secondsOfOutput(0, 15));
    await tuning;
    await write(secondsOfOutput(15, 20));

    const later = await tune();
    await settlePromises(5);

    expect(later.seconds()).toEqual(range(10, 20));
  });

  it("leaves a later viewer ten seconds behind when the first left at once", async () => {
    const { clock, tune, write } = createHarness();
    const tuning = tune();
    await settlePromises(20);
    await write(secondsOfOutput(0, 15));
    (await tuning).leave();
    await settlePromises(5);
    // Inside the idle grace, so the broadcast runs on with nobody watching.
    for (const second of range(15, 19)) {
      clock.advanceBy(1_000);
      await write(secondsOfOutput(second, second + 1));
    }

    const later = await tune();
    await settlePromises(5);

    expect(later.seconds()).toEqual(range(9, 19));
  });
});
