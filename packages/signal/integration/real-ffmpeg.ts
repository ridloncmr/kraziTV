// Real-FFmpeg helpers shared by this package's opt-in integration suites; nothing under src/ imports them.
// `test:ffmpeg` runs two suites at a time: they check wall-clock delivery, and
// a few 1080p channels encoding at once fall behind on a busy machine (ADR 0018).
import { execFileSync, spawnSync } from "node:child_process";

import { NodeProcessSpawner } from "@krazitv/process";
import { expect } from "vitest";

import {
  createChannelStreamManager,
  createFfmpegSignalPackager,
  DEFAULT_BROADCAST_PROFILE,
  detectCatchUpRate,
  defaultOffAirFontFile,
  SystemRuntime,
  type BroadcastProfile,
  type ChannelStreamManagerContract,
  type CurrentPlayoutResult,
  type PlayoutCursor,
  type SelectedPlayoutItem,
  type SignalLogger,
} from "../src/index.js";
import { buildFfmpegArguments } from "../src/ffmpeg/packaging/arguments/ffmpeg-arguments.js";
import { planPackaging } from "../src/krazi-morph/plan-packaging.js";
import type { SourceFacts } from "../src/playout/contracts.js";
import { FakePlayoutProvider } from "../src/testing/fake-playout-provider.js";
import { InMemoryTransitionCoordinator } from "../src/testing/in-memory-transition-coordinator.js";
import {
  programSignalItem,
  type ProgramSignalItem,
} from "../src/testing/program-signal-item.js";
import {
  selectedProgram,
  type SelectedProgram,
} from "../src/testing/selected-program.js";
import { ScriptedAuthorization } from "../src/testing/scripted-authorization.js";
import {
  SOFTWARE_ENCODER,
  type CurrentEncoder,
} from "../src/video-encoder/contracts.js";

type VideoFacts = NonNullable<SourceFacts["video"]>;

/** The FFmpeg the suites run: `FFMPEG_PATH`, else the one on PATH. */
export const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";

/** The font production draws cards in: `FFMPEG_FONT_FILE`, else the platform's. */
export const fontFile =
  process.env.FFMPEG_FONT_FILE ||
  defaultOffAirFontFile(process.platform, process.env.WINDIR);

/** The one channel the broadcast suites tune. */
export const CHANNEL = "69";

/** The longest pause delivery may show once an item is airing (ADR 0016). */
const DELIVERY_GAP_CEILING_MS = 700;

/**
 * The longest a boundary may wait for the next item's first chunk. An item
 * prepared a full lead ahead is held ready and answers in about 15 ms. One
 * started at the boundary makes up its startup in a burst (ADR 0018), so it can
 * answer in under 200 ms, which the ceiling above would let pass.
 */
const FIRST_CHUNK_CEILING_MS = 100;

/**
 * The longest hole in the sound a splice may leave between toned items: a
 * few frames. FFmpeg's default sound packets left 150 to 400 ms (ADR 0021).
 */
export const MAX_SOUND_HOLE_MS = 120;

/** The packager's own limit on an airing process that writes nothing. */
export const STALL_TIMEOUT_MS = 5_000;

/**
 * The longest pause a viewer may see when the airing process goes silent:
 * the stall timeout, then a cold stand-in's start.
 */
export const STALL_RECOVERY_CEILING_MS = STALL_TIMEOUT_MS + 2_500;

/** A logger that says nothing, so the suites' output is FFmpeg's alone. */
export const silentLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

/** Whether the FFmpeg under test lets its catch-up speed be set, as the server asks at startup. */
export const hasCatchUpRate = await detectCatchUpRate({
  spawner: new NodeProcessSpawner(),
  timers: new SystemRuntime(),
  logger: silentLogger,
  ffmpegPath,
});

/**
 * Runs FFmpeg to completion and returns its stderr, where FFmpeg writes its
 * stream and filter reports. Fails the suite rather than skipping when
 * FFmpeg is missing.
 */
export function runFfmpeg(
  args: readonly string[],
  failure: string,
  input?: Buffer,
): string {
  const result = spawnSync(
    ffmpegPath,
    // The capture arrives on stdin, so `-nostdin` is never passed here.
    args[0] === "-version" ? args : ["-hide_banner", ...args],
    {
      input,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `${failure} ("${ffmpegPath}"). Install FFmpeg or set FFMPEG_PATH: ${result.stderr?.trim() || result.error?.message}`,
      { cause: result.error },
    );
  }
  return result.stderr;
}

/** Options that give `makeTonedClip` 5.1 sound with its tone in all six speakers. */
export const TONE_IN_EVERY_SPEAKER = [
  "-af",
  "pan=5.1|FL=c0|FR=c0|FC=c0|LFE=c0|BL=c0|BR=c0",
] as const;

/**
 * Makes a clip of a generated picture over a steady tone, so silence in a
 * capture can only mean a hole or a card. `options` go to its encoder.
 */
export function makeTonedClip(
  path: string,
  video: string,
  { seconds, frequency = 440 }: { seconds: number; frequency?: number },
  ...options: string[]
): void {
  const tone = `sine=frequency=${frequency}:sample_rate=48000:d=${seconds}`;
  runFfmpeg(
    [
      ...["-y", "-f", "lavfi", "-i", `${video}:d=${seconds}`],
      ...["-f", "lavfi", "-i", tone, ...options],
      ...["-c:v", "libx264", "-c:a", "aac", path],
    ],
    `FFmpeg could not generate the fixture ${path}`,
  );
}

/**
 * What a scan would record about a clip's picture: progressive square pixels
 * at 30 fps unless a suite says otherwise.
 */
export function videoFacts(
  width: number,
  height: number,
  overrides: Partial<VideoFacts> = {},
): SourceFacts {
  return {
    video: {
      codec: "h264",
      width,
      height,
      sampleAspectRatio: { num: 1, den: 1 },
      fieldOrder: "progressive",
      fieldOrderSource: "header",
      frameRate: { num: 30, den: 1 },
      ...overrides,
    },
    audio: null,
  };
}

/**
 * Packages a silent one-second clip from what is known of it, with no session or
 * schedule, and answers the file aired.
 */
export function packageClip(
  mediaPath: string,
  known: Pick<ProgramSignalItem, "sourceFacts"> & Partial<ProgramSignalItem>,
  profile: BroadcastProfile = DEFAULT_BROADCAST_PROFILE,
): string {
  const item = programSignalItem({ mediaPath, hasAudio: false, ...known });
  const plan = planPackaging(item, {
    profile,
    encoder: SOFTWARE_ENCODER,
    startsSession: false,
    previous: undefined,
  });
  const aired = `${mediaPath}.${profile.deinterlace}.ts`;
  runFfmpeg(
    ["-y", ...buildFfmpegArguments(item, plan).slice(0, -1), aired],
    `FFmpeg could not package ${mediaPath}`,
  );
  return aired;
}

/**
 * Keeps the capture's own clock when `expectCleanDecode` reads the report.
 * The null muxer otherwise counts in frames at the rate FFmpeg guessed from
 * the first seconds. A faster item, or a splice a few milliseconds wide that
 * lowers the guess to 29.92 fps, then puts two good frames on one count,
 * which reads as time running backward.
 */
export const DECODE_CLOCK = ["-enc_time_base", "-1"] as const;

/**
 * Asserts FFmpeg decoded a capture cleanly from its report: no corrupt
 * frame, and no timestamp running backward at a splice, which browser
 * players cannot play past (ADR 0021).
 */
export function expectCleanDecode(analysis: string): void {
  expect(analysis).not.toMatch(/corrupt/i);
  expect(analysis).not.toMatch(
    /out of order|non monoton|timestamp discontinuity/i,
  );
}

/** Lets a real broadcast run for a fixed wall-clock span. */
export function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, delayMs));
}

/**
 * Lists this test process's direct children whose command line contains
 * `marker`. `ps` is the one portable view of another process's arguments on
 * Linux and macOS; the packager exposes no process IDs, by design.
 */
export function childrenMatching(marker: string): number[] {
  const listing = execFileSync("ps", ["-ww", "-A", "-o", "pid=,ppid=,args="], {
    encoding: "utf8",
  });
  return listing
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((match) => match !== null)
    .filter(
      ([, , ppid, args]) =>
        Number(ppid) === process.pid && args?.includes(marker),
    )
    .map(([, pid]) => Number(pid));
}

/**
 * Signals the one FFmpeg child encoding `mediaPath`: SIGKILL ends it as the
 * OOM killer would, SIGSEGV as a crash of its own does, and SIGSTOP freezes it
 * alive and silent, as a hang does.
 */
export function signalFfmpegFor(
  mediaPath: string,
  signal: "SIGKILL" | "SIGSEGV" | "SIGSTOP" = "SIGKILL",
): number {
  const pids = childrenMatching(mediaPath);
  expect(pids, `one FFmpeg process for ${mediaPath}`).toHaveLength(1);
  const pid = pids[0] ?? Number.NaN;
  process.kill(pid, signal);
  return pid;
}

/** A program as kraziBrain selects it, airing from its media's start. */
export function program(
  scheduleEntryId: string,
  mediaPath: string,
  startsAt: number,
  durationMs: number,
  overrides: Partial<SelectedProgram> = {},
): SelectedProgram {
  return selectedProgram({
    channelId: CHANNEL,
    scheduleEntryId,
    mediaItemId: `media-${scheduleEntryId}`,
    mediaPath,
    title: scheduleEntryId,
    startsAt,
    endsAt: startsAt + durationMs,
    durationMs,
    ...overrides,
  });
}

/** What airs at `evaluatedAt`, joined at its offset. */
export function current(
  item: SelectedProgram,
  evaluatedAt: number,
  broadcastProfile: BroadcastProfile = DEFAULT_BROADCAST_PROFILE,
): CurrentPlayoutResult {
  return {
    status: "current",
    broadcastProfile,
    channelId: CHANNEL,
    scheduleRevision: item.scheduleRevision,
    evaluatedAt,
    mediaOffsetMs: item.startOffsetMs + evaluatedAt - item.startsAt,
    item,
  };
}

/**
 * Composes the production manager over the real FFmpeg packager on the wall
 * clock, with every channel enabled and generous budgets, so a suite varies
 * only its schedule and its prepare lead.
 */
export function startManager(
  runtime: SystemRuntime,
  options: {
    provider: FakePlayoutProvider;
    coordinator: InMemoryTransitionCoordinator;
    prepareLeadMs: number;
    /** What programs encode on; unset is software. */
    encoder?: CurrentEncoder | undefined;
    logger?: SignalLogger | undefined;
  },
): ChannelStreamManagerContract {
  const { encoder, logger = silentLogger } = options;
  return createChannelStreamManager({
    authorization: new ScriptedAuthorization(),
    playoutProvider: options.provider,
    packager: createFfmpegSignalPackager({
      ffmpegPath,
      hasCatchUpRate,
      logger,
      timers: runtime,
      clock: runtime,
      terminationGraceMs: 5_000,
      itemReadinessTimeoutMs: 15_000,
      offAirFontFile: fontFile,
      ...(encoder && { currentEncoder: () => encoder }),
    }),
    clock: runtime,
    timers: runtime,
    transitionCoordinator: options.coordinator,
    prepareLeadMs: options.prepareLeadMs,
    startupTimeoutMs: 15_000,
    recoveryTimeoutMs: 15_000,
    subscriberBufferLimitBytes: 64 * 1024 * 1024,
    // The server's own limit, which holds the whole join backlog (ADR 0018).
    retentionLimitBytes: 16 * 1024 * 1024,
    idleGraceMs: 1_000,
    logger,
  });
}

/** One viewer's capture of a scripted broadcast. */
interface BroadcastCapture {
  startsAt: number;
  capture: Buffer;
  /** The capture as it came, one entry per arrival. */
  chunks: readonly Buffer[];
  /** When each chunk reached the viewer. */
  arrivals: number[];
  /** What the viewer had received `ms` after its first chunk. */
  receivedWithin: (ms: number) => Buffer;
  /** What each boundary committed, in order, and when. */
  commits: { cursor: PlayoutCursor; atMs: number }[];
}

/**
 * Airs back-to-back items on the wall clock and captures them as one viewer
 * would, tuning in `tuneOffsetMs` into the first item, until `captureMs` after
 * that item's start. The last item must outlast the capture, because nothing
 * follows it. Fails if the viewer is dropped.
 */
export async function captureBroadcast(
  schedule: (
    startsAt: number,
  ) => readonly [SelectedProgram, ...SelectedPlayoutItem[]],
  options: {
    captureMs: number;
    prepareLeadMs: number;
    tuneOffsetMs?: number;
    profile?: BroadcastProfile;
    encoder?: CurrentEncoder;
    logger?: SignalLogger;
  },
): Promise<BroadcastCapture> {
  const runtime = new SystemRuntime();
  const tunedAt = runtime.now();
  const startsAt = tunedAt - (options.tuneOffsetMs ?? 0);
  const [first, ...following] = schedule(startsAt);
  const provider = new FakePlayoutProvider();
  provider.enqueueCurrent(current(first, tunedAt, options.profile));
  provider.enqueueCurrent(current(first, tunedAt, options.profile));
  provider.setTimeline([first, ...following]);
  const coordinator = new InMemoryTransitionCoordinator(runtime);
  coordinator.setSchedule(CHANNEL, [first, ...following]);
  const manager = startManager(runtime, {
    provider,
    coordinator,
    prepareLeadMs: options.prepareLeadMs,
    encoder: options.encoder,
    logger: options.logger,
  });

  const subscription = await manager.subscribe(CHANNEL);
  const chunks: Buffer[] = [];
  const arrivals: number[] = [];
  let closed = false;
  subscription.stream.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
    arrivals.push(runtime.now());
  });
  subscription.stream.on("close", () => (closed = true));
  await wait(startsAt + options.captureMs - runtime.now());
  expect(closed).toBe(false);
  subscription.close();
  await manager.shutdown();

  return {
    startsAt,
    capture: Buffer.concat(chunks),
    chunks,
    arrivals,
    receivedWithin: (ms) =>
      Buffer.concat(
        chunks.filter(
          (_, index) => (arrivals[index] ?? 0) <= (arrivals[0] ?? 0) + ms,
        ),
      ),
    commits: coordinator.calls.map(({ candidate, atMs }) => ({
      cursor: candidate.cursor,
      atMs,
    })),
  };
}

/** Asserts what airs next was held ready at its boundary, so its first chunk came at once. */
export function expectReadyAt(
  arrivals: readonly number[],
  boundaryAt: number,
): void {
  const first = arrivals.find((at) => at >= boundaryAt) ?? Infinity;
  expect(first - boundaryAt).toBeLessThan(FIRST_CHUNK_CEILING_MS);
}

/**
 * Asserts the next item was ready at its boundary, and that delivery never
 * paused after it (ADR 0016). Counted from the boundary, because an item read ahead of its
 * airtime ends its output early and delivery waits for the boundary: the viewer
 * already holds that media (ADR 0018).
 */
export function expectNoDeliveryPause(
  arrivals: readonly number[],
  boundaryAt: number,
): void {
  const after = arrivals.filter(
    (at) => at >= boundaryAt && at <= boundaryAt + 3_000,
  );
  expect(after.length).toBeGreaterThan(2);
  expectReadyAt(arrivals, boundaryAt);
  const laterGaps = after
    .slice(1)
    .map((at, index) => at - (after[index] ?? boundaryAt));
  expect(Math.max(...laterGaps)).toBeLessThan(DELIVERY_GAP_CEILING_MS);
}

/**
 * The longest pause between chunk arrivals inside `[from, to]`. A pause still
 * running at `to` counts up to there, so one that outlasts the window is not
 * missed.
 */
export function longestGapMs(
  arrivals: readonly number[],
  from: number,
  to: number,
): number {
  const inside = arrivals.filter((at) => at >= from && at <= to);
  inside.push(to);
  expect(inside.length).toBeGreaterThan(2);
  let longest = 0;
  for (let index = 1; index < inside.length; index += 1) {
    longest = Math.max(
      longest,
      (inside[index] ?? 0) - (inside[index - 1] ?? 0),
    );
  }
  return longest;
}
