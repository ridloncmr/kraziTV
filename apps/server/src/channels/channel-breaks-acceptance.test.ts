// CLOCK-011: one worker follows an entry's segments and clips from stored rows.
import type { SignalPlayoutItem } from "@krazitv/signal";
import { afterEach, describe, expect, it, vi } from "vitest";

import { iso, send } from "../testing/api-requests.js";
import { seedBreaks } from "../testing/break-fixtures.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { ManualTimers } from "../testing/manual-timers.js";
import { recordingLog } from "../testing/recording-log.js";
import { saveReservation } from "../testing/reservation-fixtures.js";
import {
  listenOnLoopback,
  openStreamRequest,
  readChunk,
} from "../testing/stream-client.js";
import {
  cleanUpStreamingServers,
  startStreamingServer,
} from "../testing/streaming-server.js";
import { PREPARE_LEAD_MS } from "./runtime/prepare-lead.js";

afterEach(cleanUpStreamingServers);

const MINUTE = 60_000;
const CHANNEL_ID = channelFixture.id;
const CHANNEL_URL = `/channels/${CHANNEL_ID}`;
// A minute before the first episode's first break, at 7 minutes in.
const TUNED_AT = FIXTURE_TIME + 6 * MINUTE;

/** Watches a channel whose 22-minute first episode has breaks, a minute before the first unless told when. */
async function watchChannelWithBreaks(tunedAt = TUNED_AT) {
  const timers = new ManualTimers();
  const context = await startStreamingServer(
    {},
    {
      timers,
      startAt: tunedAt,
      seed: (db) => seedBreaks(db, ["item-001", "item-002", "item-003"]),
    },
  );
  const { server, recording, clock, dependencies } = context;
  const viewer = await openStreamRequest(
    `${await listenOnLoopback(server)}${CHANNEL_URL}/stream`,
  );
  await readChunk(viewer.response);
  const [session] = recording.sessions;
  if (session === undefined) throw new Error("no session started");

  /** Lists what the stored schedule airs from the tune to `end`. */
  const listItems = async (end: number) => {
    const timeline = await dependencies.playout.getTimeline(
      CHANNEL_ID,
      tunedAt,
      end,
      recordingLog(),
    );
    if (timeline.kind !== "timeline") throw new Error(timeline.kind);
    return timeline.items.flatMap((item) =>
      item.type === "off_air" ? [] : [item],
    );
  };

  /** Runs the clock to a wait of the worker's that is due at `at`. */
  const passWait = async (at: number) => {
    const delayMs = at - clock.now();
    if (delayMs <= 0) return;
    await vi.waitFor(() => expect(timers.delays).toContain(delayMs));
    clock.set(at);
    timers.fire(delayMs);
  };

  /** Runs the clock over the lead before a boundary, until its item is held. */
  const prepareFor = async (boundary: number) => {
    const { length } = session.prepared;
    await passWait(boundary - PREPARE_LEAD_MS);
    await vi.waitFor(() => expect(session.prepared).toHaveLength(length + 1));
  };

  /** Runs the clock over a boundary, until its item is on the air. */
  const cross = async (boundary: number) => {
    const { length } = session.commits;
    await passWait(boundary);
    await vi.waitFor(() => expect(session.commits).toHaveLength(length + 1));
  };

  return { ...context, viewer, session, listItems, prepareFor, cross };
}

/** What a session was given of a program or clip: its file, where in it, and how long. */
function aired(item: SignalPlayoutItem) {
  if (item.kind !== "program") throw new Error("off-air time aired");
  const { mediaItemId, startsAt, mediaOffsetMs, playDurationMs } = item;
  return { mediaItemId, startsAt, mediaOffsetMs, playDurationMs };
}

describe("a worker on a channel with breaks", () => {
  it("airs every segment and clip once, in order and with no gap, and goes on into the next entry", async () => {
    const { session, listItems, prepareFor, cross, viewer } =
      await watchChannelWithBreaks();
    const items = await listItems(FIXTURE_TIME + 40 * MINUTE);
    const [, ...following] = items;
    expect(new Set(items.map((item) => item.scheduleEntryId)).size).toBe(2);
    expect(items.filter(({ type }) => type === "clip").length).toBeGreaterThan(
      5,
    );

    for (const { startsAt } of following) {
      await prepareFor(startsAt);
      await cross(startsAt);
    }

    expect(session.commits.map(({ item }) => aired(item))).toEqual(
      following.map((item) => ({
        mediaItemId: item.mediaItemId,
        startsAt: item.startsAt,
        mediaOffsetMs: item.startOffsetMs,
        playDurationMs: item.endsAt - item.startsAt,
      })),
    );
    for (const [index, { startsAt }] of following.entries()) {
      expect(startsAt).toBe(items[index]?.endsAt);
    }
    // Nothing was prepared twice, and the same viewer saw all of it.
    expect(session.prepared).toHaveLength(following.length);
    expect(viewer.response.closed).toBe(false);
  });

  it("joins a viewer who tunes in during a break 4 s into its clip, and takes the show up where it stopped", async () => {
    const breakAt = FIXTURE_TIME + 7 * MINUTE;
    const { session, listItems, prepareFor, cross } =
      await watchChannelWithBreaks(breakAt + 4_000);
    const [clip, ...following] = await listItems(FIXTURE_TIME + 40 * MINUTE);
    const back = following.findIndex(({ type }) => type === "program");

    for (const { startsAt } of following.slice(0, back + 1)) {
      await prepareFor(startsAt);
      await cross(startsAt);
    }

    expect(clip).toMatchObject({ type: "clip", startsAt: breakAt });
    expect(session.initialItem).toMatchObject({
      mediaItemId: clip?.mediaItemId,
      startsAt: breakAt,
      mediaOffsetMs: 4_000,
    });
    const returned = session.commits.at(-1)?.item;
    expect(returned).toMatchObject({
      mediaItemId: "item-001",
      mediaOffsetMs: 7 * MINUTE,
    });
  });

  it.each([
    { when: "before its first break", crossed: 0 },
    { when: "during its own break", crossed: 1 },
  ])(
    "airs the rest of an entry whose show goes missing $when",
    async ({ crossed }) => {
      const context = await watchChannelWithBreaks();
      const { db, recording, session, listItems, prepareFor, cross } = context;
      const [show, ...following] = await listItems(FIXTURE_TIME + 40 * MINUTE);
      const rest = following.filter(
        (item) => item.scheduleEntryId === show?.scheduleEntryId,
      );
      for (const { startsAt } of rest.slice(0, crossed)) {
        await prepareFor(startsAt);
        await cross(startsAt);
      }

      // As a scan's commit does: the row, then the schedule.
      await db
        .updateTable("media_items")
        .set({ status: "missing" })
        .where("id", "=", "item-001")
        .execute();
      await context.dependencies.schedules.regenerate(
        CHANNEL_ID,
        recordingLog(),
      );
      for (const { startsAt } of rest.slice(crossed)) {
        await prepareFor(startsAt);
        await cross(startsAt);
      }

      const committed = session.commits.map(({ item }) => aired(item));
      expect(committed.map(({ mediaItemId }) => mediaItemId)).toEqual(
        rest.map((item) => item.mediaItemId),
      );
      // Each later segment of the show was prepared where the last one stopped.
      expect(
        committed.filter(({ mediaItemId }) => mediaItemId === "item-001"),
      ).toMatchObject([
        { mediaOffsetMs: 7 * MINUTE, playDurationMs: 8 * MINUTE },
        { mediaOffsetMs: 15 * MINUTE, playDurationMs: 7 * MINUTE },
      ]);
      expect(recording.sessions).toHaveLength(1);
      expect(context.viewer.response.closed).toBe(false);
    },
  );

  it("cuts a clip where an interruption starts, and drops the rest of the break", async () => {
    const { server, session, listItems, prepareFor, cross, clock, viewer } =
      await watchChannelWithBreaks();
    const [, clip] = await listItems(FIXTURE_TIME + 40 * MINUTE);
    const clipAt = clip?.startsAt ?? 0;
    await prepareFor(clipAt);
    await cross(clipAt);
    clock.set(clipAt + 5_000);
    const cutAt = clipAt + 10_000;

    const special = await saveReservation(
      server,
      "POST",
      `${CHANNEL_URL}/reservations`,
      {
        startsAt: iso(cutAt),
        interrupts: true,
        source: { kind: "media_items", mediaItemIds: ["item-003"] },
      },
    );
    expect(special.status).toBe(201);
    await prepareFor(cutAt);
    expect(session.commits).toHaveLength(1);
    await cross(cutAt);

    expect(session.commits.map(({ item }) => aired(item))).toMatchObject([
      { mediaItemId: clip?.mediaItemId, startsAt: clipAt },
      { mediaItemId: "item-003", startsAt: cutAt, mediaOffsetMs: 0 },
    ]);
    expect(viewer.response.closed).toBe(false);
  });

  it("reports the clip on the air with the show it belongs to, and no media path", async () => {
    const { server, listItems } = await watchChannelWithBreaks();
    const items = await listItems(FIXTURE_TIME + 40 * MINUTE);
    const [show, clip, next] = items;
    const back = items.find(
      ({ type }, index) => index > 1 && type === "program",
    );
    const following = items.find(
      (item) => item.scheduleEntryId !== show?.scheduleEntryId,
    );

    const now = await send(
      server,
      "GET",
      `${CHANNEL_URL}/now?at=${iso((clip?.startsAt ?? 0) + 4_000)}`,
    );
    const window = await send(
      server,
      "GET",
      `${CHANNEL_URL}/playout?start=${iso(TUNED_AT)}&end=${iso(TUNED_AT + 5 * MINUTE)}`,
    );

    expect(now.body.currentItem).toMatchObject({
      type: "clip",
      clipKind: "commercial",
      scheduleEntryId: show?.scheduleEntryId,
      mediaItemId: clip?.mediaItemId,
      startsAt: iso(clip?.startsAt ?? 0),
      endsAt: iso(clip?.endsAt ?? 0),
      offsetMs: 4_000,
    });
    expect(now.body.nextItem).toMatchObject({
      scheduleEntryId: show?.scheduleEntryId,
      startsAt: iso(next?.startsAt ?? 0),
    });
    expect(now.body.program).toEqual({
      title: show?.title,
      startsAt: iso(FIXTURE_TIME),
      endsAt: iso(following?.startsAt ?? 0),
      returnsAt: iso(back?.startsAt ?? 0),
    });
    expect(now.body.nextProgram).toMatchObject({
      type: "program",
      scheduleEntryId: following?.scheduleEntryId,
      startsAt: iso(following?.startsAt ?? 0),
    });
    expect(window.body.items.slice(0, 2)).toMatchObject([
      { type: "program", scheduleEntryId: show?.scheduleEntryId },
      { type: "clip", scheduleEntryId: show?.scheduleEntryId },
    ]);
    expect(window.body.items[0]).not.toHaveProperty("clipKind");
    expect(JSON.stringify([now.body, window.body])).not.toContain("/media/");
  });

  it("lists each show in the guide through its last break, and no clip", async () => {
    const { server, listItems } = await watchChannelWithBreaks();
    const end = FIXTURE_TIME + 40 * MINUTE;
    const items = await listItems(end);

    const guide = await send(
      server,
      "GET",
      `${CHANNEL_URL}/schedule?start=${iso(TUNED_AT)}&end=${iso(end)}`,
    );

    const [show, following] = guide.body.entries;
    const own = items.filter((item) => item.scheduleEntryId === show.id);
    expect(own.at(-1)?.type).toBe("clip");
    expect(show.endsAt).toBe(iso(own.at(-1)?.endsAt ?? 0));
    expect(following.startsAt).toBe(show.endsAt);
    expect(guide.body.entries.map(({ id }: { id: string }) => id)).toEqual([
      ...new Set(items.map((item) => item.scheduleEntryId)),
    ]);
  });
});
