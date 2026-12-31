import { FfmpegSignalPackager } from "../ffmpeg/packaging/ffmpeg-signal-packager.js";
import type { SignalSession } from "../signal-packager/contracts.js";
import type { CurrentEncoder } from "../video-encoder/contracts.js";
import { VIDEO_PID } from "../ffmpeg/mpeg-ts/mpeg-ts-packet-run.js";
import { FakeClock } from "./fake-clock.js";
import { FakeProcess, FakeProcessSpawner } from "./fake-process.js";
import { MarkerReadinessInspector } from "./marker-readiness-inspector.js";
import {
  programSignalItem,
  type ProgramSignalItem,
} from "./program-signal-item.js";
import { RecordingLogger } from "./recording-logger.js";
import { settlePromises } from "./settle-promises.js";
import { transportPacket } from "./transport-packet.js";

/** A program joined a quarter second in, with a path no log may carry. */
export const initialItem = (
  overrides: Partial<ProgramSignalItem> = {},
): ProgramSignalItem =>
  programSignalItem({
    mediaPath: "C:/private/media/movie.mkv",
    mediaOffsetMs: 250,
    playDurationMs: 30_000,
    ...overrides,
  });

/** Every media path exists, so only tests about missing media see a stand-in prepared. */
export const presentMedia = async (): Promise<boolean> => true;

/** The graphics chip a check would find on an AMD or Intel machine. */
export const VAAPI: CurrentEncoder = {
  hardware: { name: "h264_vaapi", device: "/dev/dri/renderD128" },
  maxCeiling: 1440,
};

/**
 * A packager over scripted children on a clock the test moves: the first
 * process is `child`, then `later` in order.
 */
export const createPackagerHarness = (
  later: readonly FakeProcess[] = [],
  options: Partial<ConstructorParameters<typeof FfmpegSignalPackager>[0]> = {},
) => {
  const child = new FakeProcess();
  const spawner = new FakeProcessSpawner();
  const timers = new FakeClock();
  const logger = new RecordingLogger();
  for (const process of [child, ...later]) spawner.enqueue(process);

  const packager = new FfmpegSignalPackager({
    isMediaPresent: presentMedia,
    isLogoPresent: () => true,
    ffmpegPath: "ffmpeg",
    hasCatchUpRate: false,
    spawner,
    timers,
    clock: timers,
    logger,
    createReadinessInspector: () => new MarkerReadinessInspector(),
    ...options,
  });

  return { child, spawner, timers, logger, packager };
};

/** One whole packet that also counts as usable output, naming who wrote it. */
export const usablePacket = (writer: string): Buffer => {
  const packet = transportPacket();
  packet.write(`usable-output ${writer}`, 20);
  return packet;
};

/** What a program writes when its media opens at last: its tables, then a whole keyframe. */
export const opening = (): Buffer =>
  Buffer.concat([
    transportPacket({ pid: 0 }),
    transportPacket({ pid: VIDEO_PID, keyframe: true }),
    usablePacket("opened"),
    transportPacket({ pid: VIDEO_PID, pesStart: true }),
  ]);

/** Lets a child write, and the session act on it. */
export const write = async (
  process: FakeProcess,
  output: string | Buffer,
): Promise<void> => {
  process.writeStdout(output);
  await settlePromises();
};

/** Ends a child as FFmpeg ends on media it cannot read, and lets the session act on it. */
export const fail = async (process: FakeProcess): Promise<void> => {
  process.exit({ code: 1, signal: null });
  await settlePromises(3);
};

/** The video encoder an FFmpeg process was started with. */
export const videoEncoderOf = (args: readonly string[]): string | undefined =>
  args[args.indexOf("-c:v") + 1];

/** Stops a session whose processes end only when the test says so. */
export const stopSession = async (
  session: SignalSession,
  ...processes: FakeProcess[]
): Promise<void> => {
  const stopped = session.stop();
  for (const process of processes) {
    process.exit({ code: null, signal: "SIGTERM" });
  }
  await stopped;
};
