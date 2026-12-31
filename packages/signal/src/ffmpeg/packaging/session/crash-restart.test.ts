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
  usablePacket,
  VAAPI,
  videoEncoderOf,
  write,
} from "../../../testing/packager-harness.js";
import { settlePromises } from "../../../testing/settle-promises.js";
import { trackSettlement } from "../../../testing/settlement-flag.js";
import { transportPacket } from "../../../testing/transport-packet.js";
import { AUDIO_PID, VIDEO_PID } from "../../mpeg-ts/mpeg-ts-packet-run.js";

/** Ends a child as a processor fault does. */
const crash = async (
  process: FakeProcess,
  signal: NodeJS.Signals = "SIGSEGV",
): Promise<void> => {
  process.exit({ code: null, signal });
  await settlePromises(3);
};

/** A frame `atMs` into its process's output. One that still runs airs each once the next starts. */
const frameAt = (atMs: number): Buffer =>
  transportPacket({ pid: VIDEO_PID, pts: atMs * 90 });

/** Output that covers `sentMs` at 30 fps from a keyframe, with nothing usable in it yet. */
const frames = (sentMs: number): Buffer =>
  Buffer.concat([
    transportPacket({ pid: VIDEO_PID, keyframe: true, pts: 0 }),
    transportPacket({ pid: VIDEO_PID, pts: sentMs * 90 - 3_000 }),
  ]);

/** Sound alone that covers about `sentMs`, as from an encoder that makes no picture. */
const sound = (sentMs: number): Buffer =>
  Buffer.concat(
    Array.from({ length: sentMs / 20 + 1 }, (_, frame) =>
      transportPacket({ pid: AUDIO_PID, pts: frame * 1_800 }),
    ),
  );

/** One keyframe a second with sound, `count` of them from second `from`. */
const keyframes = (count: number, from = 0): Buffer =>
  Buffer.concat(
    Array.from({ length: count }, (_, second) => {
      const pts = (from + second) * 90_000;
      return [
        transportPacket({ pid: VIDEO_PID, keyframe: true, pts }),
        transportPacket({ pid: AUDIO_PID, pts }),
      ];
    }).flat(),
  );

/** Usable output that covers `sentMs`. */
const output = (writer: string, sentMs: number): Buffer =>
  Buffer.concat([usablePacket(writer), frames(sentMs)]);

/** The value one FFmpeg option was given. */
const argument = (args: readonly string[], name: string) =>
  args[args.indexOf(name) + 1];

/**
 * A session whose first process, `child`, is on the air with a program joined at
 * its start, and half a second ahead of the clock.
 */
const startAiring = async (
  later: readonly FakeProcess[],
  {
    item = initialItem({ mediaOffsetMs: 60_000, startOffsetMs: 60_000 }),
    sentMs = 10_000,
    ...options
  }: Parameters<typeof createPackagerHarness>[1] & {
    item?: SignalPlayoutItem;
    sentMs?: number;
  } = {},
) => {
  const harness = createPackagerHarness(later, options);
  const session = harness.packager.start(item, DEFAULT_BROADCAST_PROFILE);
  const received: Buffer[] = [];
  session.output.on("data", (chunk: Buffer) => received.push(chunk));
  harness.timers.advanceBy(sentMs - 500);
  await write(harness.child, output("first", sentMs));
  return {
    ...harness,
    session,
    completed: trackSettlement(session.completion),
    broadcast: () => Buffer.concat(received).toString("latin1"),
    /** Whether each FFmpeg process so far was started for an item or a card. */
    started: () =>
      harness.spawner.spawnCalls.map(({ args }) =>
        args.join(" ").includes("text=Programming offline") ? "card" : "item",
      ),
  };
};

describe("an item whose FFmpeg crashes on the air", () => {
  it.each(["SIGSEGV", "SIGILL", "SIGBUS"] as const)(
    "starts again after %s where the broadcast had got to, and takes over from the card",
    async (signal) => {
      const [card, restart] = [new FakeProcess(), new FakeProcess()];
      const { child, session, spawner, logger, started, broadcast } =
        await startAiring([card, restart]);
      await crash(child, signal);

      expect(started()).toEqual(["item", "card", "item"]);
      const { args } = spawner.spawnCalls[2];
      expect(argument(args, "-ss")).toBe("70.000");
      expect(argument(args, "-t")).toBe("20.000");
      // Due in half a second, so it reads ahead what a full lead would give it.
      expect(argument(args, "-readrate_initial_burst")).toBe("3.000");
      expect(logger.warns.map(({ message }) => message)).toEqual([
        "signal_item_replaced_by_stand_in",
        "signal_item_restarted",
      ]);
      await write(card, usablePacket("card"));
      expect(session.describe().standIn).not.toBeNull();

      await write(
        restart,
        Buffer.concat([opening(), output("restarted", 1_000)]),
      );

      expect(broadcast()).toMatch(/first.*card.*opened/s);
      expect(card.terminationSignals).toEqual(["SIGTERM"]);
      expect(session.describe()).toMatchObject({
        item: { scheduleEntryId: "entry-1" },
        standIn: null,
      });
      await stopSession(session, card, restart);
    },
  );

  it("counts a prepared item from its own start, not the session's", async () => {
    const [second, card, restart] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, spawner } = await startAiring([
      second,
      card,
      restart,
    ]);
    const preparation = await session.prepare(
      initialItem({ scheduleEntryId: "entry-2", mediaOffsetMs: 0 }),
    );
    preparation.commit();
    await write(second, output("second", 4_000));

    await crash(second);

    expect(argument(spawner.spawnCalls[3].args, "-ss")).toBe("4.000");
    await stopSession(session, child, card, restart);
  });

  it("starts over a first item that crashed while still sending its backlog", async () => {
    const [card, restart] = [new FakeProcess(), new FakeProcess()];
    const { child, session, spawner } = await startAiring([card, restart], {
      item: initialItem({ mediaOffsetMs: 60_000 }),
      sentMs: 4_000,
    });

    await crash(child);

    // It began ten seconds before the point the viewer tuned in at.
    expect(argument(spawner.spawnCalls[2].args, "-ss")).toBe("54.000");
    expect(argument(spawner.spawnCalls[2].args, "-t")).toBe("36.000");
    await stopSession(session, card, restart);
  });

  it("counts what a failed hardware process sent before the software retry that went on from there and crashed", async () => {
    const [retry, card, restart] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, packager, spawner } = createPackagerHarness(
      [retry, card, restart],
      { currentEncoder: () => VAAPI },
    );
    const session = packager.start(
      initialItem({ mediaOffsetMs: 60_000 }),
      DEFAULT_BROADCAST_PROFILE,
    );
    session.output.resume();
    // Eight seconds of its burst, and not ready yet.
    await write(child, frames(8_000));
    await crash(child);
    // The retry sends the last two seconds of the burst, not all of it again.
    expect(argument(spawner.spawnCalls[1]?.args ?? [], "-ss")).toBe("58.000");
    await write(retry, output("retry", 7_000));

    await crash(retry);

    const encoders = spawner.spawnCalls.map(({ args }) => videoEncoderOf(args));
    expect(encoders).toEqual(["h264_vaapi", "libx264", "libx264", "libx264"]);
    expect(argument(spawner.spawnCalls[3].args, "-ss")).toBe("65.000");
    await stopSession(session, card, restart);
  });

  it("leaves the card on when the restart cannot start", async () => {
    const card = new FakeProcess();
    // No process is arranged for the restart, so its spawn throws.
    const { child, session, completed, broadcast, spawner } = await startAiring(
      [card],
    );

    await crash(child);
    expect(spawner.spawnCalls).toHaveLength(3);
    await write(card, output("card", 1_000));
    await write(card, frameAt(1_000));

    expect(broadcast()).toContain("card");
    expect(completed.settled).toBe(false);
    await stopSession(session, card);
  });

  it("restarts after what the card covered when the crash came to light only later", async () => {
    const [card, restart] = [new FakeProcess(), new FakeProcess()];
    const { child, session, spawner, timers, started } = await startAiring([
      card,
      restart,
    ]);
    await write(child, frameAt(10_000));
    // A core file being written holds the process open and silent.
    timers.advanceBy(5_000);
    expect(started()).toEqual(["item", "card"]);
    await write(card, output("card", 6_000));
    await write(card, frameAt(6_000));

    await crash(child);

    expect(started()).toEqual(["item", "card", "item"]);
    expect(argument(spawner.spawnCalls[2].args, "-ss")).toBe("76.000");
    await stopSession(session, card, restart);
  });

  it("starts off-air time over, which looks the same throughout", async () => {
    const [card, restart] = [new FakeProcess(), new FakeProcess()];
    const { child, session, spawner } = await startAiring([card, restart], {
      item: offAirSignalItem(),
    });

    await crash(child);

    expect(spawner.spawnCalls[2].args).toEqual(spawner.spawnCalls[0].args);
    await stopSession(session, card, restart);
  });

  it("restarts a film after every crash, however many, each time from where it had got to", async () => {
    const [card, ...later] = Array.from(
      { length: 13 },
      () => new FakeProcess(),
    );
    if (card === undefined) throw new Error("A card");
    const { child, session, completed, spawner, started } = await startAiring(
      [card, ...later],
      {
        item: initialItem({
          mediaOffsetMs: 0,
          startOffsetMs: 0,
          playDurationMs: 7_200_000,
        }),
      },
    );
    await crash(child);

    // Each restart airs for ten seconds, and its card never beats it.
    for (let index = 0; index < 10; index += 2) {
      const restart = later[index];
      if (restart === undefined) throw new Error("A restart");
      await write(restart, Buffer.concat([opening(), output("on", 10_100)]));
      await crash(restart);
    }

    expect(started().filter((what) => what === "item")).toHaveLength(7);
    const offsets = spawner.spawnCalls
      .filter((_, index) => started()[index] === "item")
      .slice(1)
      .map(({ args }) => Number(argument(args, "-ss")));
    for (const [index, offset] of offsets.entries()) {
      expect(offset).toBeCloseTo(10 + index * 10.1, 0);
    }
    expect(completed.settled).toBe(false);
    await stopSession(session, card, ...later);
  });

  it("gives a file that crashes at the same spot two more tries, then the card until the next item", async () => {
    const [card, restart, secondCard, again, lastCard, next] = Array.from(
      { length: 6 },
      () => new FakeProcess(),
    ) as [
      FakeProcess,
      FakeProcess,
      FakeProcess,
      FakeProcess,
      FakeProcess,
      FakeProcess,
    ];
    const { child, session, completed, started, broadcast } = await startAiring(
      [card, restart, secondCard, again, lastCard, next],
    );
    await crash(child);
    for (const process of [restart, again]) {
      await write(process, Buffer.concat([opening(), output("on", 4_000)]));
      await crash(process);
    }

    expect(started()).toEqual(["item", "card", "item", "card", "item", "card"]);
    const preparation = await session.prepare(initialItem());
    await write(next, output("next", 1_000));
    preparation.commit();
    await settlePromises();
    expect(broadcast()).toContain("next");
    expect(completed.settled).toBe(false);
    await stopSession(session, card, secondCard, lastCard, next);
  });

  it.each([
    { what: "never beats a restart", cardMs: 0 },
    { what: "airs for a second each time", cardMs: 1_000 },
  ])(
    "stops trying a file whose crash is always 40 s in, when the card $what",
    async ({ cardMs }) => {
      const spotMs = 100_000;
      // What FFmpeg has read but not sent yet when it crashes.
      const unsentMs = 4_000;
      const later = Array.from({ length: 40 }, () => new FakeProcess());
      const { child, session, spawner, started } = await startAiring(later, {
        item: initialItem({
          mediaOffsetMs: 60_000,
          startOffsetMs: 60_000,
          playDurationMs: 7_200_000,
        }),
        sentMs: spotMs - unsentMs - 60_000,
      });
      const processes = [child, ...later];
      await crash(child);

      // Every restart plays from its own offset up to the same spot.
      let restarts = 0;
      for (let index = 1; index < started().length; index += 1) {
        const process = processes[index];
        const args = spawner.spawnCalls[index]?.args;
        if (process === undefined || args === undefined) break;
        if (started()[index] === "card") {
          if (cardMs > 0) await write(process, output("card", cardMs));
          continue;
        }
        restarts += 1;
        const fromMs = Number(argument(args, "-ss")) * 1_000;
        expect(fromMs).toBeLessThan(spotMs);
        await write(
          process,
          Buffer.concat([
            opening(),
            output("on", Math.max(100, spotMs - unsentMs - fromMs)),
          ]),
        );
        await crash(process);
      }

      expect(restarts).toBe(2);
      expect(started().at(-1)).toBe("card");
      await stopSession(session, ...later);
    },
  );

  it("counts what a restart aired before it fell silent, when only then it turns out to have crashed", async () => {
    const [card, restart, secondCard, again, lastCard, third] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, timers, started } = await startAiring(
      [card, restart, secondCard, again, lastCard, third],
      {
        item: initialItem({
          mediaOffsetMs: 60_000,
          startOffsetMs: 60_000,
          playDurationMs: 600_000,
        }),
      },
    );
    await crash(child);
    await write(restart, opening());
    await crash(restart);
    // The last restart allowed in a row airs long enough to start the count over.
    await write(again, Buffer.concat([opening(), output("on", 11_000)]));
    await write(again, frameAt(11_000));
    timers.advanceBy(5_000);
    expect(started().at(-1)).toBe("card");

    await crash(again);

    expect(started()).toHaveLength(7);
    expect(started().at(-1)).toBe("item");
    await stopSession(session, card, secondCard, lastCard, third);
  });

  it("counts all a restart aired, before and after it fell silent and came back", async () => {
    const [card, restart, secondCard, again, thirdCard, fourthCard, last] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, timers, started } = await startAiring(
      [card, restart, secondCard, again, thirdCard, fourthCard, last],
      {
        item: initialItem({
          mediaOffsetMs: 60_000,
          startOffsetMs: 60_000,
          playDurationMs: 7_200_000,
        }),
      },
    );
    await crash(child);
    await write(restart, Buffer.concat([opening(), output("on", 5_000)]));
    await crash(restart);
    await write(again, Buffer.concat([opening(), output("on", 600_000)]));
    await write(again, frameAt(600_000));
    timers.advanceBy(5_000);
    expect(started().at(-1)).toBe("card");
    // Back on the air, and gone again within ten seconds.
    await write(
      again,
      Buffer.concat([
        opening(),
        frameAt(601_000),
        frameAt(603_000),
        frameAt(603_033),
      ]),
    );
    expect(session.describe().standIn).toBeNull();
    await crash(again);

    expect(started().slice(-2)).toEqual(["card", "item"]);
    expect(started()).toHaveLength(8);
    await stopSession(session, card, secondCard, thirdCard, fourthCard, last);
  });

  it("tries again behind the same card when a restart crashes before it airs", async () => {
    const [card, restart, again] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, started, broadcast } = await startAiring([
      card,
      restart,
      again,
    ]);
    await crash(child);
    // However long the card has aired by then, the restart itself never did.
    await write(card, output("card", 15_000));
    await crash(restart);
    await crash(again);

    expect(started()).toEqual(["item", "card", "item", "item"]);
    await write(card, frameAt(15_000));
    expect(broadcast()).toContain("card");
    await stopSession(session, card);
  });

  it.each<[string, (process: FakeProcess) => Promise<void>]>([
    ["fails on its media", fail],
    ["is killed", (process) => crash(process, "SIGKILL")],
    ["aborts", (process) => crash(process, "SIGABRT")],
  ])("is not restarted when its process %s", async (_, end) => {
    const card = new FakeProcess();
    const { child, session, started } = await startAiring([card]);

    await end(child);

    expect(started()).toEqual(["item", "card"]);
    await stopSession(session, card);
  });

  it("is not restarted with under three seconds of it left", async () => {
    const card = new FakeProcess();
    const { child, session, started } = await startAiring([card], {
      sentMs: 27_100,
    });

    await crash(child);

    expect(started()).toEqual(["item", "card"]);
    await stopSession(session, card);
  });

  it("is stopped behind its card at the next boundary when it has not opened by then", async () => {
    const [card, restart, next] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, broadcast } = await startAiring([
      card,
      restart,
      next,
    ]);
    await crash(child);
    const preparation = await session.prepare(initialItem());
    await write(next, output("next", 1_000));

    preparation.commit();
    expect(restart.terminationSignals).toEqual(["SIGTERM"]);
    await write(restart, opening());

    expect(broadcast()).toContain("next");
    expect(broadcast()).not.toContain("opened");
    await stopSession(session, card, restart, next);
  });

  it("is not restarted when the session is stopping", async () => {
    const { child, session, started } = await startAiring([]);

    const stopped = session.stop();
    await crash(child);
    await stopped;

    expect(started()).toEqual(["item"]);
  });

  it("restarts on the graphics chip it aired on, and never counts against it", async () => {
    const [card, restart, secondCard, again] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const evidence: string[] = [];
    const { child, session, spawner } = await startAiring(
      [card, restart, secondCard, again],
      {
        sentMs: 5_000,
        currentEncoder: () => VAAPI,
        encoderEvidence: {
          recordHardwareReady: () => evidence.push("hardware"),
          recordSoftwareRetryReady: () => evidence.push("retry"),
        },
      },
    );
    await crash(child);
    await write(restart, opening());
    await crash(restart);

    expect(spawner.spawnCalls.map(({ args }) => videoEncoderOf(args))).toEqual([
      "h264_vaapi",
      "libx264",
      "h264_vaapi",
      "libx264",
      "h264_vaapi",
    ]);
    expect(evidence).not.toContain("retry");
    await stopSession(session, card, secondCard, again);
  });
});

describe("a card that crashes on the air", () => {
  it("is followed by another, and the restart on its way still takes over", async () => {
    const [card, restart, another] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, completed, started, broadcast } = await startAiring(
      [card, restart, another],
    );
    await crash(child);
    const why = session.describe().standIn;
    await write(card, output("card", 1_000));

    await crash(card);

    expect(started()).toEqual(["item", "card", "item", "card"]);
    expect(session.describe().standIn).toEqual(why);
    await write(another, output("another", 1_000));
    await write(
      restart,
      Buffer.concat([opening(), output("restarted", 1_000)]),
    );
    expect(broadcast()).toMatch(/card.*another.*opened/s);
    expect(completed.settled).toBe(false);
    await stopSession(session, another, restart);
  });

  it("ends the session when it only ever crashes", async () => {
    const cards = [new FakeProcess(), new FakeProcess(), new FakeProcess()];
    const { child, session, completed, started } = await startAiring(cards);
    await fail(child);
    for (const card of cards) {
      expect(completed.settled).toBe(false);
      await crash(card);
    }

    expect(started()).toEqual(["item", "card", "card", "card"]);
    await expect(session.completion).rejects.toThrow();
  });
});

describe("a card with no restart behind it", () => {
  /** Airs an eight-second clip, two seconds ahead of the clock once 6.5 s of it are sent. */
  const airClip = async (later: readonly FakeProcess[]) => {
    const clip = new FakeProcess();
    const aired = await startAiring([clip, ...later]);
    const preparation = await aired.session.prepare(
      initialItem({
        scheduleEntryId: "clip",
        mediaOffsetMs: 0,
        airsAt: aired.timers.now(),
        playDurationMs: 8_000,
      }),
    );
    preparation.commit();
    aired.timers.advanceBy(4_500);
    await write(clip, output("clip", 6_500));
    await write(clip, frameAt(6_500));
    return { ...aired, clip };
  };

  it.each([
    { what: "crashed with too little left", end: (p: FakeProcess) => crash(p) },
    { what: "failed on its media", end: fail },
  ])(
    "starts only as what its item sent runs out, when that $what",
    async ({ end }) => {
      const card = new FakeProcess();
      const { child, clip, session, timers, started } = await airClip([card]);

      await end(clip);
      // Two seconds of it have yet to play, and a card takes one to start.
      timers.advanceBy(900);
      expect(started()).toEqual(["item", "item"]);
      expect(session.describe().standIn).toBeNull();
      timers.advanceBy(200);

      expect(started()).toEqual(["item", "item", "card"]);
      expect(session.describe().standIn).toEqual({ code: "packaging_failed" });
      await stopSession(session, child, card);
    },
  );

  it("never starts when the next item airs first", async () => {
    const next = new FakeProcess();
    const { child, clip, session, timers, started } = await airClip([next]);
    const preparation = await session.prepare(initialItem());
    await write(next, output("next", 1_000));
    await crash(clip);

    preparation.commit();
    timers.advanceBy(3_000);

    expect(started()).toEqual(["item", "item", "item"]);
    await stopSession(session, child, next);
  });
});

describe("an item whose FFmpeg crashes before it airs", () => {
  /** A session on air with the next program held, due in three seconds. */
  const holdNext = async (
    later: readonly FakeProcess[],
    options: Parameters<typeof startAiring>[1] = {},
  ) => {
    const held = new FakeProcess();
    const aired = await startAiring([held, ...later], options);
    const preparation = await aired.session.prepare(
      initialItem({
        scheduleEntryId: "entry-2",
        mediaOffsetMs: 7_000,
        airsAt: aired.timers.now() + 3_000,
      }),
    );
    await write(held, output("lost", 2_000));
    return { ...aired, held, preparation };
  };

  it("is held again from its start, reading ahead for the time it lost", async () => {
    const restart = new FakeProcess();
    const { child, held, preparation, session, spawner, logger, ...aired } =
      await holdNext([restart]);
    aired.timers.advanceBy(2_000);

    await crash(held);

    expect(aired.started()).toEqual(["item", "item", "item"]);
    const { args } = spawner.spawnCalls[2];
    expect(argument(args, "-ss")).toBe("7.000");
    expect(argument(args, "-t")).toBe("30.000");
    // The first had a full lead, and so needed none.
    expect(spawner.spawnCalls[1].args).not.toContain("-readrate_initial_burst");
    expect(argument(args, "-readrate_initial_burst")).toBe("2.500");
    expect(logger.warns.map(({ message }) => message)).toEqual([
      "signal_item_restarted",
    ]);
    await write(restart, output("restarted", 1_000));
    preparation.commit();
    await settlePromises();
    expect(aired.broadcast()).toContain("restarted");
    expect(aired.broadcast()).not.toContain("lost");
    expect(session.describe().standIn).toBeNull();
    await stopSession(session, child, restart);
  });

  it("airs a moment late, without a card, when it crashed just before its boundary", async () => {
    const restart = new FakeProcess();
    const { child, held, preparation, session, timers, ...aired } =
      await holdNext([restart]);
    timers.advanceBy(2_900);
    await crash(held);
    timers.advanceBy(100);

    preparation.commit();
    timers.advanceBy(1_500);
    await write(restart, output("restarted", 1_000));

    expect(aired.broadcast()).toContain("restarted");
    expect(aired.started()).toEqual(["item", "item", "item"]);
    await stopSession(session, child, restart);
  });

  it("gets its card, held for the boundary, when it crashes again", async () => {
    const [restart, card] = [new FakeProcess(), new FakeProcess()];
    const { child, held, preparation, session, ...aired } = await holdNext([
      restart,
      card,
    ]);
    await crash(held);
    await crash(restart);

    expect(aired.started()).toEqual(["item", "item", "item", "card"]);
    await write(card, output("card", 1_000));
    preparation.commit();
    await settlePromises();
    expect(aired.broadcast()).toContain("card");
    await stopSession(session, child, card);
  });

  it("gets its card when it cannot be started again", async () => {
    const { child, held, session, spawner, logger, started } = await holdNext(
      [],
    );

    // No process is arranged, so both the restart's spawn and the card's throw.
    await crash(held);

    expect(started()).toEqual(["item", "item", "item", "card"]);
    expect(spawner.spawnCalls).toHaveLength(4);
    expect(logger.warns.map(({ message }) => message)).toContain(
      "signal_item_replaced_by_stand_in",
    );
    await stopSession(session, child);
  });

  it("still gets its software retry first on hardware, and one restart after that", async () => {
    const [retry, restart, card] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, held, session, spawner, started } = await holdNext(
      [retry, restart, card],
      { currentEncoder: () => VAAPI, sentMs: 5_000 },
    );
    await crash(held);
    await crash(retry);
    await crash(restart);

    expect(spawner.spawnCalls.map(({ args }) => videoEncoderOf(args))).toEqual([
      "h264_vaapi",
      "h264_vaapi",
      "libx264",
      "libx264",
      "libx264",
    ]);
    expect(started().at(-1)).toBe("card");
    await stopSession(session, child, card);
  });

  it("stops the restart when a cut discards it, and starts nothing in its place", async () => {
    const restart = new FakeProcess();
    const { child, held, preparation, session, started } = await holdNext([
      restart,
    ]);
    await crash(held);

    const discarded = preparation.discard();
    expect(restart.terminationSignals).toEqual(["SIGKILL"]);
    await crash(restart);
    await discarded;

    expect(started()).toEqual(["item", "item", "item"]);
    await stopSession(session, child);
  });

  it.each([
    { encoder: "software", options: {} },
    { encoder: "hardware", options: { currentEncoder: () => VAAPI } },
  ])(
    "goes on where a session's first item had got to when it crashes in $encoder before the tune is answered",
    async ({ options }) => {
      const restart = new FakeProcess();
      const { child, packager, spawner } = createPackagerHarness(
        [restart],
        options,
      );
      const session = packager.start(
        initialItem({ mediaOffsetMs: 60_000 }),
        DEFAULT_BROADCAST_PROFILE,
      );
      const ready = trackSettlement(session.ready);
      session.output.resume();
      // Four of the ten seconds of backlog, which begin at 50 s, reach the viewer.
      await write(child, frames(4_000));

      await crash(child);

      const args = spawner.spawnCalls[1]?.args ?? [];
      expect(argument(args, "-ss")).toBe("54.000");
      // The six seconds of backlog left, and the program's own thirty.
      expect(argument(args, "-t")).toBe("36.000");
      expect(argument(args, "-preset")).toBe("veryfast");
      expect(ready.settled).toBe(false);
      await write(restart, output("restarted", 6_000));
      await session.ready;
      expect(session.describe().standIn).toBeNull();
      await stopSession(session, restart);
    },
  );

  it.each(
    [
      { sent: "nothing", output: Buffer.alloc(0) },
      { sent: "3.5 s of sound", output: sound(3_500) },
      { sent: "12 s of sound", output: sound(12_000) },
    ].flatMap((what) => [
      { ...what, encoder: "software", options: {} },
      {
        ...what,
        encoder: "hardware",
        options: { currentEncoder: () => VAAPI },
      },
    ]),
  )(
    "starts a session's first item over, backlog included, when its $encoder process sent $sent and no picture",
    async ({ output: sent, options }) => {
      const [restart, card, again] = [
        new FakeProcess(),
        new FakeProcess(),
        new FakeProcess(),
      ];
      const { child, packager, spawner } = createPackagerHarness(
        [restart, card, again],
        { ...options, createReadinessInspector: undefined },
      );
      const session = packager.start(
        initialItem({ mediaOffsetMs: 60_000 }),
        DEFAULT_BROADCAST_PROFILE,
      );
      const ready = trackSettlement(session.ready);
      session.output.resume();
      if (sent.byteLength > 0) await write(child, sent);

      await crash(child);

      // No viewer can start on sound, so none of it counts as sent.
      const args = spawner.spawnCalls[1]?.args ?? [];
      expect(argument(args, "-ss")).toBe("50.000");
      expect(argument(args, "-t")).toBe("40.000");
      await write(restart, keyframes(10));
      expect(ready.settled).toBe(false);
      await write(restart, keyframes(2, 10));
      await settlePromises();
      expect(ready.settled).toBe(true);

      // Later restarts leave that sound out too: 12 s were aired from 50 s.
      await crash(restart);
      const later = Number(argument(spawner.spawnCalls[3]?.args ?? [], "-ss"));
      expect(later).toBeGreaterThan(60);
      expect(later).toBeLessThanOrEqual(62);
      await stopSession(session, card, again);
    },
  );

  it("answers the tune once the rest of the backlog is sent, not all of it again", async () => {
    const restart = new FakeProcess();
    const { child, packager } = createPackagerHarness([restart], {
      createReadinessInspector: undefined,
    });
    const session = packager.start(
      initialItem({ mediaOffsetMs: 60_000 }),
      DEFAULT_BROADCAST_PROFILE,
    );
    const ready = trackSettlement(session.ready);
    session.output.resume();
    await write(child, Buffer.concat([keyframes(8), frameAt(7_967)]));
    await crash(child);

    // Two seconds are left: a keyframe for each, and the one they start on.
    await write(restart, keyframes(2));
    expect(ready.settled).toBe(false);
    await write(restart, keyframes(1, 2));

    await settlePromises();
    expect(ready.settled).toBe(true);
    await stopSession(session, restart);
  });
});
