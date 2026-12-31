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
import { VIDEO_PID } from "../../mpeg-ts/mpeg-ts-packet-run.js";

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

/** Output that covers `sentMs` at 30 fps, with nothing usable in it yet. */
const frames = (sentMs: number): Buffer =>
  Buffer.concat([
    frameAt(0),
    transportPacket({ pid: VIDEO_PID, pts: sentMs * 90 - 3_000 }),
  ]);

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

  it("leaves out what a failed hardware process sent before the software retry that crashed", async () => {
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
    // The retry starts the burst again, ten seconds before the viewer's offset.
    await write(retry, output("retry", 15_000));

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

  it("restarts once, then leaves the card until the next item", async () => {
    const [card, restart, secondCard, next] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { child, session, completed, started, broadcast } = await startAiring(
      [card, restart, secondCard, next],
    );
    await crash(child);
    await write(restart, opening());

    await crash(restart);

    expect(started()).toEqual(["item", "card", "item", "card"]);
    const preparation = await session.prepare(initialItem());
    await write(next, output("next", 1_000));
    preparation.commit();
    await settlePromises();
    expect(broadcast()).toContain("next");
    expect(completed.settled).toBe(false);
    await stopSession(session, card, secondCard, next);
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
    const [card, restart, secondCard] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const evidence: string[] = [];
    const { child, session, spawner } = await startAiring(
      [card, restart, secondCard],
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
    ]);
    expect(evidence).not.toContain("retry");
    await stopSession(session, card, secondCard);
  });
});
