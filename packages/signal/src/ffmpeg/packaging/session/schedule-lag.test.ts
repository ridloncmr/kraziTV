import { describe, expect, it } from "vitest";

import { DEFAULT_BROADCAST_PROFILE } from "../../../krazi-morph/contracts.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";
import { FakeProcess } from "../../../testing/fake-process.js";
import { offAirSignalItem } from "../../../testing/off-air-signal-item.js";
import {
  createPackagerHarness,
  fail,
  initialItem,
  opening,
  stopSession,
  VAAPI,
  write,
} from "../../../testing/packager-harness.js";
import { settlePromises } from "../../../testing/settle-promises.js";
import { transportPacket } from "../../../testing/transport-packet.js";
import {
  MPEG_TS_PACKET_BYTES,
  pesTimestampFields,
  readTimestamp,
  VIDEO_PID,
} from "../../mpeg-ts/mpeg-ts-packet-run.js";

const LEAD_MS = 3_000;
/** What an item airs for: under the five silent seconds that bring a card. */
const AIRTIME_MS = 4_000;
/** Long enough to crash and still have enough left to start again. */
const LONG_MS = 20_000;
/** What each process sends beyond what it was asked for: AAC's first frame and its rounding. */
const OVERRUN_MS = 33;
/** What the fakes' last frame lasts, at 30 fps. */
const FRAME_TICKS = 3_000;
/** What a file cut off early is short of, past any held frame. */
const CUT_OFF_MS = 4_000;
/** What a small picture's card takes to its first output, and a large one's. */
const QUICK_CARD_MS = 200;
const SLOW_CARD_MS = 1_100;
/** How far into an item its process crashes with time to start again. */
const CRASH_AT_MS = 5_000;
/** What a crash too late for a restart leaves to its card. */
const LATE_CRASH_LEFT_MS = 2_500;

/** A `part` of a show goes on after a break; the rest are over when they end. */
type Kind = "clip" | "part" | "program" | "tailed" | "off_air";

/**
 * What becomes of an item. `crash` is on the air early enough to start again,
 * and `late_crash` only once the next item is prepared, so a card covers the rest.
 */
type Fate =
  | "whole"
  | "retried"
  | "missing"
  | "unreadable"
  | "cut_off"
  | "crash"
  | "late_crash";
const MISSING_PATH = "gone.mkv";

const canvasSource = { sourceFacts: null, sourceHints: null };

/** One item of a kind, airing at `at`. */
const itemOf = (
  kind: Kind,
  at: number,
  airtimeMs: number,
): SignalPlayoutItem =>
  kind === "off_air"
    ? offAirSignalItem({ startsAt: at, airtimeMs })
    : initialItem({
        scheduleEntryId: `at-${at}`,
        mediaOffsetMs: 0,
        airsAt: at,
        playDurationMs: kind === "tailed" ? airtimeMs - 1_000 : airtimeMs,
        blackTailMs: kind === "tailed" ? 1_000 : 0,
        canvasSource: kind === "clip" ? canvasSource : null,
        stopsMidMedia: kind === "part",
      });

/** How long a process was told to send for, in milliseconds. */
const askedForMs = (args: readonly string[]): number =>
  Math.round(Number(args[args.lastIndexOf("-t") + 1]) * 1_000);

/** Output that covers `sentMs` from a keyframe, all of it finished. */
const output = (sentMs: number): Buffer =>
  Buffer.concat([
    opening(),
    transportPacket({ pid: VIDEO_PID, keyframe: true, pts: 0 }),
    transportPacket({ pid: VIDEO_PID, pts: sentMs * 90 - FRAME_TICKS }),
    transportPacket({ pid: VIDEO_PID, pesStart: true }),
  ]);

/** Has a process send `sentMs` and end, as one does about a lead early. */
const sendAll = async (process: FakeProcess, sentMs: number): Promise<void> => {
  await write(process, output(sentMs));
  process.exit({ code: 0, signal: null });
  await settlePromises(3);
};

/** A session on the air, and a way to air one item after another on it. */
const startChannel = async ({
  hardware = false,
  overrunMs = OVERRUN_MS,
}: { hardware?: boolean; overrunMs?: number } = {}) => {
  const { child, spawner, timers, packager } = createPackagerHarness([], {
    isMediaPresent: async (path) => path !== MISSING_PATH,
    ...(hardware && { currentEncoder: () => VAAPI }),
  });
  const session = packager.start(initialItem(), DEFAULT_BROADCAST_PROFILE);
  let newestTicks = 0;
  session.output.on("data", (chunk: Buffer) => {
    for (let at = 0; at < chunk.byteLength; at += MPEG_TS_PACKET_BYTES) {
      const fields = pesTimestampFields(chunk, at);
      if (fields === undefined) continue;
      newestTicks = Math.max(newestTicks, readTimestamp(chunk, fields.ptsAt));
    }
  });
  await sendAll(child, 10_000);
  let boundaryAt = timers.now() + LEAD_MS;
  let first: { at: number; ms: number } | undefined;

  const processes: FakeProcess[] = [];

  /** Gives the session its next process. */
  const nextProcess = (): FakeProcess => {
    const process = new FakeProcess();
    processes.push(process);
    spawner.enqueue(process);
    return process;
  };
  const lastAskedForMs = () =>
    askedForMs(spawner.spawnCalls.at(-1)?.args ?? []);

  /** Crashes a process that is on the air. */
  const crash = async (process: FakeProcess): Promise<void> => {
    process.exit({ code: null, signal: "SIGSEGV" });
    await settlePromises(3);
  };
  /** Waits for the airing item's `card` to be started, and plays it until `endsAt`. */
  const airCard = async (
    card: FakeProcess,
    startMs: number,
    endsAt: number,
  ): Promise<void> => {
    // The session's first process is not one of `processes`.
    while (spawner.spawnCalls.length <= processes.length) {
      timers.advanceBy(50);
      await settlePromises();
    }
    timers.advanceBy(startMs);
    await write(card, output(endsAt - timers.now()));
  };
  /** An airing item that crashes once the next is prepared. */
  let dying: FakeProcess | undefined;

  /**
   * Airs one item until the next is due to be prepared. Answers how far behind
   * the schedule it started, against the first one, and what its process gave up.
   */
  const air = async (
    kind: Kind,
    fate: Fate = "whole",
    airtimeMs = AIRTIME_MS,
  ): Promise<{ behindMs: number; givesUpMs: number }> => {
    let process = nextProcess();
    const item = itemOf(kind, boundaryAt, airtimeMs);
    const preparation = await session.prepare(
      fate === "missing" && item.kind === "program"
        ? { ...item, mediaPath: MISSING_PATH }
        : item,
    );
    const givesUpMs = airtimeMs - lastAskedForMs();
    if (fate === "retried" || fate === "unreadable") {
      const failed = process;
      process = nextProcess();
      await fail(failed);
    }
    if (fate === "crash") {
      await write(process, output(CRASH_AT_MS));
    } else if (fate === "late_crash") {
      await write(process, output(airtimeMs - LATE_CRASH_LEFT_MS));
    } else {
      const extraMs = fate === "cut_off" ? -CUT_OFF_MS : overrunMs;
      await sendAll(process, lastAskedForMs() + extraMs);
    }
    if (dying !== undefined) {
      const card = nextProcess();
      await crash(dying);
      await airCard(card, SLOW_CARD_MS, boundaryAt);
      dying = undefined;
    }
    timers.advanceBy(boundaryAt - timers.now());
    // Every frame so far belongs to the items before it.
    const start = { at: boundaryAt, ms: (newestTicks + FRAME_TICKS) / 90 };
    first ??= start;
    preparation.commit();
    await settlePromises();
    boundaryAt += airtimeMs;
    if (fate === "crash") {
      nextProcess();
      const restart = nextProcess();
      await crash(process);
      await sendAll(restart, lastAskedForMs() + overrunMs);
    }
    if (fate === "cut_off") {
      await airCard(nextProcess(), QUICK_CARD_MS, boundaryAt);
    }
    if (fate === "late_crash") {
      dying = process;
      // It writes as it plays, or it would count as stalled.
      while (timers.now() < boundaryAt - LEAD_MS - AIRTIME_MS) {
        timers.advanceBy(AIRTIME_MS);
        await write(process, transportPacket({ pid: 0 }));
      }
    }
    timers.advanceBy(boundaryAt - LEAD_MS - timers.now());
    return {
      behindMs: Math.round(start.ms - first.ms - (start.at - first.at)),
      givesUpMs,
    };
  };

  return {
    air,
    /** Airs several items, and answers how far behind each after the first started. */
    lagsOver: async (
      kinds: readonly Kind[],
      fate?: Fate,
      airtimeMs?: number,
    ): Promise<number[]> => {
      const lagsMs: number[] = [];
      for (const kind of kinds) {
        lagsMs.push((await air(kind, fate, airtimeMs)).behindMs);
      }
      return lagsMs.slice(1);
    },
    /** How many cards start by the end of the airing item. */
    cardsToItsEnd: async (): Promise<number> => {
      const before = spawner.spawnCalls.length;
      nextProcess();
      timers.advanceBy(boundaryAt - 1 - timers.now());
      await settlePromises(3);
      return spawner.spawnCalls.length - before;
    },
    stop: () => stopSession(session, ...processes),
  };
};

/** The same few kinds over and over. */
const repeat = (kinds: readonly Kind[], times: number): Kind[] =>
  Array.from({ length: times }, () => kinds).flat();

describe("how far behind the schedule many joins leave a viewer", () => {
  const channels: { what: string; kinds: Kind[]; cycleJoins: number }[] = [
    { what: "clips", kinds: ["clip"], cycleJoins: 1 },
    { what: "whole programs", kinds: ["program"], cycleJoins: 1 },
    {
      what: "a show with breaks",
      kinds: ["part", "clip", "clip"],
      cycleJoins: 2,
    },
    {
      what: "a show with one-clip breaks",
      kinds: ["part", "clip"],
      cycleJoins: 2,
    },
    { what: "programs with black tails", kinds: ["tailed"], cycleJoins: 1 },
    {
      what: "off-air time between clips",
      kinds: ["clip", "off_air"],
      cycleJoins: 2,
    },
  ];
  // The usual overrun, one over half of what an item once gave up, and nearly the most there is.
  const overrunsMs = [33, 75, 110];

  it.each(
    channels.flatMap((channel) =>
      overrunsMs.map((overrunMs) => ({ ...channel, overrunMs })),
    ),
  )(
    "never adds up over $what that each send $overrunMs ms too much",
    async ({ kinds, cycleJoins, overrunMs }) => {
      const { lagsOver, stop } = await startChannel({ overrunMs });

      const lagsMs = await lagsOver(repeat(kinds, 120 / kinds.length));

      expect(lagsMs).toHaveLength(119);
      expect(Math.max(...lagsMs)).toBeLessThanOrEqual(
        2 * cycleJoins * overrunMs,
      );
      expect(Math.min(...lagsMs)).toBeGreaterThanOrEqual(0);
      await stop();
    },
  );

  it("never adds up over clips retried in software", async () => {
    const { lagsOver, stop } = await startChannel({ hardware: true });

    const lagsMs = await lagsOver(repeat(["clip"], 60), "retried");

    expect(Math.max(...lagsMs)).toBeLessThanOrEqual(2 * OVERRUN_MS);
    await stop();
  });
});

describe("how far behind a viewer is when no clip of a show's breaks can air", () => {
  it.each<{ what: string; fate: Fate; clipMs: number; limitMs: number }>([
    { what: "missing", fate: "missing", clipMs: AIRTIME_MS, limitMs: 132 },
    {
      what: "unreadable",
      fate: "unreadable",
      clipMs: AIRTIME_MS,
      limitMs: 132,
    },
    // Each card starts on the air, up to a second sooner than it is needed.
    { what: "cut off", fate: "cut_off", clipMs: LONG_MS, limitMs: 1_000 },
  ])(
    "never adds up when all are $what, and takes nothing from the show",
    async ({ fate, clipMs, limitMs }) => {
      const { air, stop } = await startChannel();
      const lagsMs: number[] = [];
      for (let breaks = 0; breaks < 20; breaks += 1) {
        const part = await air("part");
        expect(part.givesUpMs).toBe(0);
        lagsMs.push(part.behindMs);
        for (let clip = 0; clip < 4; clip += 1) {
          lagsMs.push((await air("clip", fate, clipMs)).behindMs);
        }
      }

      expect(Math.max(...lagsMs)).toBeLessThanOrEqual(limitMs);
      expect(Math.min(...lagsMs)).toBeGreaterThanOrEqual(0);
      await stop();
    },
  );
});

describe("what the item after one that did not air whole gives up", () => {
  /** Leaves the viewer well behind, as parts of a show with no clip between them do. */
  const fallBehind = (air: (kind: Kind) => Promise<unknown>) =>
    repeat(["part"], 9).reduce(
      (aired, kind) => aired.then(() => air(kind)),
      Promise.resolve<unknown>(undefined),
    );

  it("is nothing after a restart, which already skipped what the output was behind", async () => {
    const { air, cardsToItsEnd, stop } = await startChannel();
    await fallBehind(air);
    const crashed = await air("part", "crash", LONG_MS);
    expect(crashed.behindMs).toBeGreaterThan(200);

    const tailed = await air("tailed", "whole", LONG_MS);

    expect(tailed.givesUpMs).toBe(0);
    expect(tailed.behindMs).toBe(OVERRUN_MS);
    expect(await cardsToItsEnd()).toBe(0);
    await stop();
  });

  it("starts no card when a crash came too late to change it", async () => {
    const { air, cardsToItsEnd, stop } = await startChannel();
    await fallBehind(air);
    await air("part", "late_crash", LONG_MS);

    const tailed = await air("tailed", "whole", LONG_MS);

    // More than was still owed, and past what a file cut off early would get a card for.
    expect(tailed.givesUpMs - tailed.behindMs).toBeGreaterThan(
      150 + OVERRUN_MS,
    );
    expect(await cardsToItsEnd()).toBe(0);
    await stop();
  });

  it("is a quarter of a second at most, for as many programs as it takes", async () => {
    const { air, stop } = await startChannel();
    await air("program");
    await air("clip", "cut_off", LONG_MS);

    const given: number[] = [];
    for (let programs = 0; programs < 8; programs += 1) {
      given.push((await air("program")).givesUpMs);
    }

    // The first follows a card, so it leaves it to the next.
    expect(given[0]).toBe(0);
    expect(given[1]).toBe(250);
    expect(given.slice(-2)).toEqual([OVERRUN_MS, OVERRUN_MS]);
    await stop();
  });

  it("is nothing for off-air time, and the item after it makes up for both", async () => {
    const { air, stop } = await startChannel();
    await air("program");
    await air("program");

    expect((await air("off_air")).givesUpMs).toBe(0);
    expect((await air("program")).givesUpMs).toBeGreaterThan(0);
    await stop();
  });
});
