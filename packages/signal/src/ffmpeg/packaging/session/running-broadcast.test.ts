import { describe, expect, it } from "vitest";

import { DEFAULT_BROADCAST_PROFILE } from "../../../krazi-morph/contracts.js";
import type { SourceFacts } from "../../../playout/contracts.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";
import { FakeProcess } from "../../../testing/fake-process.js";
import { offAirSignalItem } from "../../../testing/off-air-signal-item.js";
import {
  createPackagerHarness,
  initialItem,
  stopSession,
  VAAPI,
} from "../../../testing/packager-harness.js";
import { settlePromises } from "../../../testing/settle-promises.js";
import { transportPacket } from "../../../testing/transport-packet.js";
import { VIDEO_PID } from "../../mpeg-ts/mpeg-ts-packet-run.js";

const sourceFacts: SourceFacts = {
  video: {
    codec: "mpeg4",
    width: 640,
    height: 480,
    sampleAspectRatio: null,
    fieldOrder: "progressive",
    fieldOrderSource: "detected",
    frameRate: { num: 15, den: 1 },
  },
  audio: { channels: 2, channelLayout: "stereo" },
};

const cartoon = initialItem({ sourceFacts, startsAt: 1_000 });
const movie = initialItem({
  scheduleEntryId: "entry-2",
  mediaItemId: "media-2",
  startsAt: 2_000,
});

/** A session encoding on the graphics chip, with what it says and what it logged. */
const start = (
  later: readonly FakeProcess[] = [],
  options: Parameters<typeof createPackagerHarness>[1] = {},
  item: SignalPlayoutItem = cartoon,
) => {
  const harness = createPackagerHarness(later, {
    currentEncoder: () => VAAPI,
    ...options,
  });
  const session = harness.packager.start(item, DEFAULT_BROADCAST_PROFILE);
  session.output.resume();
  return {
    ...harness,
    session,
    /** The plan last logged, without the item it was logged under. */
    lastLoggedPlan: () => {
      const planned = harness.logger.infos.findLast(
        ({ message }) => message === "signal_item_planned",
      );
      const { channelId, scheduleEntryId, mediaItemId, item, ...plan } =
        planned?.context ?? {};
      void [channelId, scheduleEntryId, mediaItemId, item];
      return plan;
    },
  };
};

const write = async (
  process: FakeProcess,
  output: string | Buffer,
): Promise<void> => {
  process.writeStdout(output);
  await settlePromises();
};

const fail = async (process: FakeProcess): Promise<void> => {
  process.exit({ code: 1, signal: null });
  await settlePromises(3);
};

describe("what a running session says it broadcasts", () => {
  it("names a program with its facts and the plan logged for it, and no path", async () => {
    const { child, session, lastLoggedPlan } = start();

    const broadcast = session.describe();

    expect(broadcast).toEqual({
      item: {
        kind: "program",
        scheduleEntryId: "entry-1",
        mediaItemId: "media-1",
        startsAt: 1_000,
        sourceFacts,
      },
      plan: lastLoggedPlan(),
      standIn: null,
    });
    expect(broadcast.plan).toMatchObject({
      canvas: { width: 640, height: 480 },
      video: { encoder: "h264_vaapi" },
    });
    expect(JSON.stringify(broadcast)).not.toContain("private");
    await stopSession(session, child);
  });

  it("changes to a prepared item only at its commit", async () => {
    const next = new FakeProcess();
    const { child, session, lastLoggedPlan } = start([next]);
    const before = session.describe();

    const preparation = await session.prepare(movie);
    expect(session.describe()).toEqual(before);

    preparation.commit();
    expect(session.describe()).toEqual({
      item: {
        kind: "program",
        scheduleEntryId: "entry-2",
        mediaItemId: "media-2",
        startsAt: 2_000,
        sourceFacts: null,
      },
      plan: lastLoggedPlan(),
      standIn: null,
    });
    await stopSession(session, child, next);
  });

  it("names off-air time by its start alone", async () => {
    const { child, session, lastLoggedPlan } = start(
      [],
      {},
      offAirSignalItem({ startsAt: 3_000 }),
    );

    expect(session.describe()).toEqual({
      item: { kind: "off_air", startsAt: 3_000 },
      plan: lastLoggedPlan(),
      standIn: null,
    });
    await stopSession(session, child);
  });

  it("gives the software plan and its reason once a retry replaces a first process", async () => {
    const retry = new FakeProcess();
    const { child, session, lastLoggedPlan } = start([retry]);

    await fail(child);

    expect(session.describe()).toMatchObject({
      item: { scheduleEntryId: "entry-1" },
      plan: {
        video: { encoder: "libx264" },
        reasons: expect.arrayContaining([
          { rule: "encoder", name: "libx264", because: "retry" },
        ]),
      },
      standIn: null,
    });
    expect(session.describe().plan).toEqual(lastLoggedPlan());
    await stopSession(session, retry);
  });

  it("gives a prepared item's software plan at its commit, not when the retry starts", async () => {
    const [second, retry] = [new FakeProcess(), new FakeProcess()];
    const { child, session } = start([second, retry]);
    await write(child, "usable-output");
    const preparation = await session.prepare(movie);

    await fail(second);
    expect(session.describe()).toMatchObject({
      item: { scheduleEntryId: "entry-1" },
      plan: { video: { encoder: "h264_vaapi" } },
    });

    preparation.commit();
    expect(session.describe()).toMatchObject({
      item: { scheduleEntryId: "entry-2" },
      plan: { video: { encoder: "libx264" } },
      standIn: null,
    });
    await stopSession(session, child, retry);
  });

  it("keeps the item but gives the card's plan while a stand-in covers a failure, until the next commit", async () => {
    const [card, next] = [new FakeProcess(), new FakeProcess()];
    const { child, session, logger, lastLoggedPlan } = start([card, next]);
    await write(child, "usable-output");
    child.writeStderr("C:/private/media/movie.mkv: Invalid data");

    await fail(child);

    const broadcast = session.describe();
    expect(broadcast).toMatchObject({
      item: { scheduleEntryId: "entry-1", sourceFacts },
      plan: {
        canvas: { width: 640, height: 480 },
        video: { encoder: "libx264" },
      },
    });
    expect(broadcast.standIn).toEqual({ code: "packaging_failed" });
    expect(broadcast.plan).toEqual(lastLoggedPlan());
    expect(JSON.stringify(broadcast)).not.toMatch(/private|Invalid data/);
    expect(logger.warns.at(-1)?.context).toMatchObject(broadcast.standIn ?? {});

    (await session.prepare(movie)).commit();
    expect(session.describe()).toMatchObject({
      item: { scheduleEntryId: "entry-2" },
      plan: { video: { encoder: "h264_vaapi" } },
      standIn: null,
    });
    await stopSession(session, card, next);
  });

  it("ends the stand-in, back on the item's own plan, when a stalled item writes again", async () => {
    const card = new FakeProcess();
    const { child, session, timers } = start([card]);
    const planned = session.describe();
    const marked = transportPacket({ fill: 9 });
    marked.write("usable-output", 20);
    await write(child, marked);

    timers.advanceBy(5_000);
    expect(session.describe()).toMatchObject({
      item: { scheduleEntryId: "entry-1" },
      plan: { video: { encoder: "libx264" } },
      standIn: { code: "packaging_failed", reason: "output_stalled" },
    });

    await write(
      child,
      Buffer.concat([
        transportPacket({ pid: 0 }),
        transportPacket({ pid: VIDEO_PID, keyframe: true }),
        transportPacket({ pid: VIDEO_PID, pesStart: true }),
      ]),
    );
    expect(session.describe()).toEqual(planned);
    await stopSession(session, child, card);
  });

  it("says a missing file is why its prepared stand-in airs", async () => {
    const card = new FakeProcess();
    const { child, session } = start([card], {
      isMediaPresent: async () => false,
    });

    const preparation = await session.prepare(movie);
    expect(session.describe().standIn).toBeNull();
    preparation.commit();

    expect(session.describe()).toMatchObject({
      item: { scheduleEntryId: "entry-2" },
      plan: { video: { encoder: "libx264" } },
      standIn: { code: "media_unavailable" },
    });
    await stopSession(session, child, card);
  });
});
