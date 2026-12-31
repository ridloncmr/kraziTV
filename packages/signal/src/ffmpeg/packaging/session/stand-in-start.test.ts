import { describe, expect, it } from "vitest";

import { DEFAULT_BROADCAST_PROFILE } from "../../../krazi-morph/contracts.js";
import { FakeProcess } from "../../../testing/fake-process.js";
import {
  createPackagerHarness,
  fail,
  initialItem,
  opening,
  stopSession,
  usablePacket,
  write,
} from "../../../testing/packager-harness.js";
import { settlePromises } from "../../../testing/settle-promises.js";
import { trackSettlement } from "../../../testing/settlement-flag.js";
import { transportPacket } from "../../../testing/transport-packet.js";
import { VIDEO_PID } from "../../mpeg-ts/mpeg-ts-packet-run.js";

const nextItem = initialItem({
  scheduleEntryId: "entry-2",
  mediaItemId: "media-2",
});

/** A session on air whose first program just sent its last output, as one does about a lead early. */
const startAiring = async (
  later: readonly FakeProcess[],
  options: Parameters<typeof createPackagerHarness>[1] = {},
) => {
  const harness = createPackagerHarness(later, options);
  const session = harness.packager.start(
    initialItem(),
    DEFAULT_BROADCAST_PROFILE,
  );
  const received: Buffer[] = [];
  session.output.on("data", (chunk: Buffer) => received.push(chunk));
  await write(harness.child, usablePacket("first"));
  harness.child.exit({ code: 0, signal: null });
  await settlePromises(3);
  return {
    ...harness,
    session,
    /** Everything the broadcast has carried, as text the tests can search. */
    broadcast: () => Buffer.concat(received).toString("latin1"),
    /** Whether each FFmpeg process so far was started for a program or a card. */
    started: () =>
      harness.spawner.spawnCalls.map(({ args }) =>
        args.join(" ").includes("text=Programming offline")
          ? "card"
          : "program",
      ),
    standIns: () =>
      harness.logger.warns.filter(
        ({ message }) => message === "signal_item_replaced_by_stand_in",
      ),
  };
};

describe("when the stand-in for an item that fails before it airs starts", () => {
  it("starts as soon as the held process dies, and airs what it held at the commit", async () => {
    const [second, card] = [new FakeProcess(), new FakeProcess()];
    const { session, broadcast, started, standIns } = await startAiring([
      second,
      card,
    ]);
    const preparation = await session.prepare(nextItem);
    await write(second, usablePacket("second"));

    await fail(second);
    expect(started()).toEqual(["program", "program", "card"]);
    expect(standIns()).toHaveLength(1);
    expect(session.describe()).toMatchObject({
      item: { scheduleEntryId: "entry-1" },
      standIn: null,
    });
    await write(card, usablePacket("card"));
    expect(broadcast()).not.toContain("card");

    preparation.commit();
    await settlePromises();
    expect(broadcast()).toContain("usable-output card");
    expect(broadcast()).not.toContain("second");
    expect(started()).toHaveLength(3);
    expect(session.describe()).toMatchObject({
      item: { scheduleEntryId: "entry-2" },
      standIn: { code: "packaging_failed" },
    });
    await stopSession(session, card);
  });

  it("holds a card for each of several unreadable clips in a row", async () => {
    const clips = Array.from({ length: 6 }, () => ({
      clip: new FakeProcess(),
      card: new FakeProcess(),
    }));
    const { session, broadcast, started, standIns } = await startAiring(
      clips.flatMap(({ clip, card }) => [clip, card]),
    );

    for (const [index, { clip, card }] of clips.entries()) {
      const preparation = await session.prepare(
        initialItem({ scheduleEntryId: `clip-${index}` }),
      );
      await fail(clip);
      await write(card, usablePacket(`card-${index}`));
      const beforeCommit = started().length;
      preparation.commit();
      await settlePromises();
      expect(broadcast()).toContain(`card-${index}`);
      expect(started()).toHaveLength(beforeCommit);
    }

    expect(standIns()).toHaveLength(6);
    await stopSession(session, ...clips.map(({ card }) => card));
  });

  it("commits a card that is still starting, and airs it once it writes", async () => {
    const [second, card] = [new FakeProcess(), new FakeProcess()];
    const { session, timers, broadcast, started } = await startAiring([
      second,
      card,
    ]);
    const preparation = await session.prepare(nextItem);
    timers.advanceBy(2_900);
    await fail(second);
    preparation.commit();

    // A card has its readiness timeout to start, however long the silence.
    timers.advanceBy(6_000);
    await write(card, usablePacket("card"));

    expect(broadcast()).toContain("usable-output card");
    expect(started()).toHaveLength(3);
    await stopSession(session, card);
  });

  it("tries the card again at the commit when it could not start before", async () => {
    const second = new FakeProcess();
    const { session, spawner, started } = await startAiring([second]);
    const completed = trackSettlement(session.completion);
    const preparation = await session.prepare(nextItem);
    // No process is arranged for the card, so its spawn throws.
    await fail(second);
    expect(completed.settled).toBe(false);

    const card = new FakeProcess();
    spawner.enqueue(card);
    preparation.commit();

    expect(started()).toEqual(["program", "program", "card", "card"]);
    expect(completed.settled).toBe(false);
    await stopSession(session, card);
  });

  it("airs another card when the held one failed too, and ends the session only if that fails", async () => {
    const [second, card, another] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { session, broadcast, started } = await startAiring([
      second,
      card,
      another,
    ]);
    const completed = trackSettlement(session.completion);
    const preparation = await session.prepare(nextItem);
    await fail(second);
    await fail(card);
    expect(started()).toEqual(["program", "program", "card"]);

    preparation.commit();
    expect(started()).toEqual(["program", "program", "card", "card"]);
    await write(another, usablePacket("another"));
    expect(broadcast()).toContain("another");
    expect(completed.settled).toBe(false);

    await fail(another);
    await expect(session.completion).rejects.toThrow();
  });

  it.each([
    { held: "for an unreadable file", missing: false },
    { held: "for a missing file", missing: true },
  ])(
    "airs another card when one held $held finishes before a boundary that comes late",
    async ({ missing }) => {
      const [second, card, third, nextCard] = [
        new FakeProcess(),
        new FakeProcess(),
        new FakeProcess(),
        new FakeProcess(),
      ];
      const { session, timers, broadcast, started, standIns } =
        await startAiring(
          missing ? [card, third, nextCard] : [second, card, third, nextCard],
          missing
            ? { isMediaPresent: async (path) => path !== "gone.mkv" }
            : {},
        );
      const completed = trackSettlement(session.completion);
      const clip = await session.prepare(
        missing ? { ...nextItem, mediaPath: "gone.mkv" } : nextItem,
      );
      if (!missing) await fail(second);
      timers.advanceBy(3_000);
      await write(card, usablePacket("card"));
      clip.commit();
      const why = session.describe().standIn;
      const next = await session.prepare(nextItem);
      await write(third, usablePacket("third"));

      // It started before its clip, so it ends well before the clip does.
      card.exit({ code: 0, signal: null });
      await settlePromises(3);
      timers.advanceBy(5_000);
      expect(started().at(-1)).toBe("card");
      expect(session.describe().standIn).toEqual(why);
      expect(standIns().at(-1)?.context).toMatchObject({ ...why });
      await write(nextCard, usablePacket("another"));
      expect(broadcast()).toContain("another");

      next.commit();
      await settlePromises();
      expect(broadcast()).toContain("third");
      expect(completed.settled).toBe(false);
      await stopSession(session, third, nextCard);
    },
  );

  it("stops the held card when its preparation is discarded", async () => {
    const [second, card, third] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { session, started } = await startAiring([second, card, third]);
    const preparation = await session.prepare(nextItem);
    await fail(second);

    const discarded = preparation.discard();
    expect(card.terminationSignals).toEqual(["SIGKILL"]);
    await fail(card);
    await discarded;

    await session.prepare(nextItem);
    expect(started()).toEqual(["program", "program", "card", "program"]);
    await stopSession(session, third);
  });

  it("starts no card for a held process that ends because the session stops", async () => {
    const second = new FakeProcess();
    const { session, started } = await startAiring([second]);
    await session.prepare(nextItem);

    const stopped = session.stop();
    await fail(second);
    await stopped;

    expect(started()).toEqual(["program", "program"]);
  });
});

describe("when the stand-in for an item whose file ends early starts", () => {
  /**
   * Commits a ten-second item whose process sent `sentMs` of it and ended two
   * seconds before its boundary.
   */
  const airEndedEarly = async (
    sentMs: number,
    commitLateMs = 0,
    cardAired = false,
  ) => {
    const [clip, card] = [new FakeProcess(), new FakeProcess()];
    const aired = await startAiring([clip, card]);
    const preparation = await aired.session.prepare({
      ...nextItem,
      airsAt: aired.timers.now() + 3_000,
      playDurationMs: 10_000,
    });
    // A frame at 30 fps lasts to the end of what was sent.
    const pts = [0, sentMs * 90 - 3_000];
    await write(
      clip,
      Buffer.concat([
        usablePacket("clip"),
        ...pts.map((at) => transportPacket({ pid: VIDEO_PID, pts: at })),
      ]),
    );
    aired.timers.advanceBy(1_000);
    clip.exit({ code: 0, signal: null });
    await settlePromises(3);
    aired.timers.advanceBy(2_000 + commitLateMs);
    // Which the program before it gets while the boundary waits.
    if (cardAired) await write(card, usablePacket("card"));
    preparation.commit();
    return { ...aired, card };
  };

  it.each([
    {
      what: "a cut-off file, as what it sent runs out",
      sentMs: 4_500,
      at: 3_500,
    },
    {
      // Five seconds after a whole file would have been all sent.
      what: "a file that filled its airtime, only once its boundary is late",
      sentMs: 10_000,
      at: 11_500,
    },
  ])("covers $what", async ({ sentMs, at }) => {
    const { session, timers, started, standIns, card } =
      await airEndedEarly(sentMs);

    timers.advanceBy(at - 1);
    expect(started()).toEqual(["program", "program"]);
    timers.advanceBy(1);
    expect(started()).toEqual(["program", "program", "card"]);
    expect(standIns()[0]?.context).toMatchObject({ reason: "output_stalled" });
    await stopSession(session, card);
  });

  it.each([
    { what: "is on time", lateMs: 0 },
    { what: "waits a moment to commit", lateMs: 20 },
    { what: "waits a second to commit", lateMs: 1_000 },
  ])(
    "starts no card for a filled item when its boundary $what, and gives the next item its time to open",
    async ({ lateMs }) => {
      const { session, spawner, timers, started, card } =
        await airEndedEarly(10_000);
      const next = new FakeProcess();
      spawner.enqueue(next);
      timers.advanceBy(7_000);
      // The harness's second process serves the next item here.
      const preparation = await session.prepare({
        ...nextItem,
        airsAt: timers.now() + 3_000,
      });
      timers.advanceBy(3_000 + lateMs);
      expect(started()).toEqual(["program", "program", "program"]);

      preparation.commit();
      // Not open yet: silence has run since 3.5 s before the boundary.
      timers.advanceBy(1_499 - lateMs);
      expect(started()).toHaveLength(3);
      timers.advanceBy(1);
      expect(started().at(-1)).toBe("card");
      await stopSession(session, card, next);
    },
  );

  it.each([
    { what: "by what the item before it ran over", overMs: 200, laterMs: 200 },
    { what: "by half a second at most", overMs: 2_000, laterMs: 500 },
  ])("comes later $what", async ({ overMs, laterMs }) => {
    const [before, clip, card] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { session, timers, started } = await startAiring([
      before,
      clip,
      card,
    ]);
    const airsAt = timers.now();
    const send = (process: FakeProcess, sentMs: number) =>
      write(
        process,
        Buffer.concat([
          usablePacket("item"),
          ...[0, sentMs * 90 - 3_000].map((pts) =>
            transportPacket({ pid: VIDEO_PID, pts }),
          ),
          transportPacket({ pid: VIDEO_PID, pesStart: true }),
        ]),
      );
    const item = { ...nextItem, playDurationMs: 4_000 };
    (await session.prepare({ ...item, airsAt })).commit();
    await send(before, 4_000 + overMs);
    timers.advanceBy(4_000);

    const next = await session.prepare({
      ...item,
      airsAt: airsAt + 4_000,
      playDurationMs: 10_000,
    });
    await send(clip, 4_500);
    clip.exit({ code: 0, signal: null });
    await settlePromises(3);
    next.commit();

    // It ran out after 4.5 s, and a card takes about one to start.
    timers.advanceBy(3_500 + laterMs - 1);
    expect(started()).toHaveLength(3);
    timers.advanceBy(1);
    expect(started().at(-1)).toBe("card");
    await stopSession(session, before, card);
  });

  it.each([{ lateMs: 4_000 }, { lateMs: 7_000 }])(
    "counts a cut-off item from its commit when a card covered its boundary, $lateMs ms late, and the next is late too",
    async ({ lateMs }) => {
      // Five seconds of file and its held frame, as a ten-second clip cut in half.
      const { session, spawner, timers, started, card } = await airEndedEarly(
        8_500,
        lateMs,
        true,
      );
      const clipCard = new FakeProcess();
      spawner.enqueue(clipCard);

      // The viewer had the card until the commit, then gets 8.5 s of the clip.
      timers.advanceBy(7_499);
      expect(started()).toEqual(["program", "program", "card"]);
      timers.advanceBy(1);
      expect(started()).toEqual(["program", "program", "card", "card"]);
      await stopSession(session, card, clipCard);
    },
  );

  it("gives an item committed after its airtime the usual silence, so the next one is not carded with it", async () => {
    const { session, spawner, timers, started, card } = await airEndedEarly(
      4_500,
      10_000,
    );
    // The program before it fell silent while the boundary waited.
    expect(started()).toEqual(["program", "program", "card"]);
    const clipCard = new FakeProcess();
    spawner.enqueue(clipCard);

    timers.advanceBy(4_999);
    expect(started()).toHaveLength(3);
    timers.advanceBy(1);
    expect(started()).toHaveLength(4);
    await stopSession(session, card, clipCard);
  });
});

describe("when the stand-in for an item slow to open starts", () => {
  it("counts the silence from the last output, not from the boundary", async () => {
    const [second, card] = [new FakeProcess(), new FakeProcess()];
    const { session, timers, started, standIns } = await startAiring([
      second,
      card,
    ]);
    const preparation = await session.prepare(nextItem);
    timers.advanceBy(3_000);
    preparation.commit();

    timers.advanceBy(1_999);
    expect(started()).toEqual(["program", "program"]);
    timers.advanceBy(1);
    expect(started()).toEqual(["program", "program", "card"]);
    // Kept alive behind the card, in case it opens after all.
    expect(second.terminationSignals).toEqual([]);
    expect(standIns()[0]?.context).toMatchObject({
      scheduleEntryId: "entry-2",
      reason: "item_readiness_timeout",
    });
    await stopSession(session, second, card);
  });

  it("gives an item that is merely late its time, and then watches it for silence", async () => {
    const [second, card] = [new FakeProcess(), new FakeProcess()];
    const { session, timers, started, standIns } = await startAiring([
      second,
      card,
    ]);
    const preparation = await session.prepare(nextItem);
    timers.advanceBy(3_000);
    preparation.commit();
    timers.advanceBy(1_500);
    await write(second, usablePacket("second"));

    timers.advanceBy(4_999);
    expect(started()).toHaveLength(2);
    timers.advanceBy(1);
    expect(started()).toHaveLength(3);
    expect(standIns()[0]?.context).toMatchObject({ reason: "output_stalled" });
    await stopSession(session, second, card);
  });

  it("gives an item prepared at its boundary five seconds after output that ran until then", async () => {
    const [second, third, card] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { session, timers, started } = await startAiring([
      second,
      third,
      card,
    ]);
    const cut = await session.prepare(nextItem);
    cut.commit();
    timers.advanceBy(3_000);
    await write(second, usablePacket("second"));
    (await session.prepare(nextItem)).commit();

    timers.advanceBy(4_999);
    expect(started()).toHaveLength(3);
    timers.advanceBy(1);
    expect(started().at(-1)).toBe("card");
    await stopSession(session, second, third, card);
  });

  it("airs the item from its beginning once it opens, however long that takes, and watches it again", async () => {
    const [second, card, secondCard] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { session, timers, logger, broadcast, started } = await startAiring([
      second,
      card,
      secondCard,
    ]);
    const preparation = await session.prepare(nextItem);
    timers.advanceBy(3_000);
    preparation.commit();
    timers.advanceBy(2_000);
    // Past the readiness timeout it would have had, the card still airing.
    for (let second = 0; second < 20; second += 1) {
      await write(card, usablePacket("card"));
      timers.advanceBy(1_000);
    }

    await write(second, opening());
    expect(broadcast()).toContain("usable-output opened");
    expect(card.terminationSignals).toEqual(["SIGTERM"]);
    expect(session.describe()).toMatchObject({
      item: { scheduleEntryId: "entry-2" },
      standIn: null,
    });
    expect(logger.infos.map(({ message }) => message)).toContain(
      "signal_item_resumed",
    );

    // Silence is timed afresh from there, and an end after it is no failure.
    second.exit({ code: 0, signal: null });
    await settlePromises(3);
    timers.advanceBy(4_999);
    expect(started()).toHaveLength(3);
    timers.advanceBy(1);
    expect(started()).toHaveLength(4);
    await stopSession(session, card, secondCard);
  });

  it("starts each later card at once through a break of clips that never open", async () => {
    const clips = Array.from({ length: 4 }, () => ({
      clip: new FakeProcess(),
      card: new FakeProcess(),
    }));
    // The first card starts after the second clip was prepared, as it airs.
    const [one, two, three, four] = clips;
    if (!one || !two || !three || !four) throw new Error("Four clips");
    const { session, timers, broadcast, started } = await startAiring([
      ...[one.clip, two.clip, one.card],
      ...[two.card, three.clip],
      ...[three.card, four.clip],
      four.card,
    ]);
    let next = await session.prepare(nextItem);
    timers.advanceBy(3_000);
    for (const [index, { card }] of clips.entries()) {
      next.commit();
      // The first waits out its five silent seconds, the others none.
      if (index === 0) {
        next = await session.prepare(nextItem);
        timers.advanceBy(2_000);
      } else {
        timers.advanceBy(0);
        if (index < 3) next = await session.prepare(nextItem);
      }
      await write(card, usablePacket(`card-${index}`));
      expect(broadcast()).toContain(`card-${index}`);
      timers.advanceBy(index === 0 ? 1_000 : 3_000);
    }

    expect(started().filter((what) => what === "card")).toHaveLength(4);
    await stopSession(
      session,
      ...clips.flatMap(({ clip, card }) => [clip, card]),
    );
  });

  it("counts the silence across an item that was replaced before it wrote", async () => {
    const [second, third, card] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { session, timers, started } = await startAiring([
      second,
      third,
      card,
    ]);
    // Two cuts in a row, neither item open before the next replaces it.
    (await session.prepare(nextItem)).commit();
    timers.advanceBy(3_000);
    (await session.prepare(nextItem)).commit();

    timers.advanceBy(1_999);
    expect(started()).toHaveLength(3);
    timers.advanceBy(1);
    expect(started().at(-1)).toBe("card");
    await stopSession(session, second, third, card);
  });

  it("stops an item that never opened at the next commit", async () => {
    const [second, card, third] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { session, timers, broadcast } = await startAiring([
      second,
      card,
      third,
    ]);
    const preparation = await session.prepare(nextItem);
    timers.advanceBy(3_000);
    preparation.commit();
    timers.advanceBy(2_000);
    await write(card, usablePacket("card"));
    const next = await session.prepare(nextItem);
    await write(third, usablePacket("third"));
    next.commit();

    expect(second.terminationSignals).toEqual(["SIGTERM"]);
    expect(card.terminationSignals).toEqual(["SIGTERM"]);
    await write(second, opening());
    expect(broadcast()).toContain("third");
    expect(broadcast()).not.toContain("opened");
    await stopSession(session, second, card, third);
  });

  it("keeps the broadcast when the process of an item that never opened cannot be stopped", async () => {
    const [second, card, third] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { session, timers, broadcast } = await startAiring([
      second,
      card,
      third,
    ]);
    const completed = trackSettlement(session.completion);
    const preparation = await session.prepare(nextItem);
    timers.advanceBy(3_000);
    preparation.commit();
    timers.advanceBy(2_000);
    await write(card, usablePacket("card"));
    const next = await session.prepare(nextItem);
    await write(third, usablePacket("third"));
    next.commit();
    card.exit({ code: null, signal: "SIGTERM" });

    // Stuck in a read, it survives the kill past every limit on stopping it.
    for (let second = 0; second < 12; second += 1) {
      timers.advanceBy(1_000);
      await write(third, usablePacket("third"));
    }
    expect(second.terminationSignals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(broadcast()).toContain("third");
    expect(completed.settled).toBe(false);
    await stopSession(session, second, third);
  });

  it("does not take the last packets of a process that hung for new output", async () => {
    const [hung, second, card] = [
      new FakeProcess(),
      new FakeProcess(),
      new FakeProcess(),
    ];
    const { session, timers, started } = await startAiring([
      hung,
      second,
      card,
    ]);
    (await session.prepare(nextItem)).commit();
    // A finished sound packet waits behind a video frame still being written.
    await write(
      hung,
      Buffer.concat([
        usablePacket("hung"),
        transportPacket({ pid: VIDEO_PID, pesStart: true }),
        transportPacket({ pid: 257, pesStart: true }),
        transportPacket({ pid: 257, pesStart: true }),
      ]),
    );
    const preparation = await session.prepare(nextItem);
    timers.advanceBy(4_000);
    preparation.commit();

    timers.advanceBy(999);
    expect(started().at(-1)).toBe("program");
    timers.advanceBy(1);
    expect(started().at(-1)).toBe("card");
    await stopSession(session, hung, second, card);
  });

  it("keeps the card when the item it covers fails to open at last", async () => {
    const [second, card] = [new FakeProcess(), new FakeProcess()];
    const { session, timers, started } = await startAiring([second, card]);
    const preparation = await session.prepare(nextItem);
    timers.advanceBy(3_000);
    preparation.commit();
    timers.advanceBy(2_000);
    await write(card, usablePacket("card"));

    await fail(second);

    expect(started()).toHaveLength(3);
    expect(session.describe().standIn).toMatchObject({
      reason: "item_readiness_timeout",
    });
    await stopSession(session, card);
  });
});
