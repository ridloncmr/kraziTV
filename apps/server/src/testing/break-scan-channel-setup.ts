// A break scan service over a channel with commercials, for tests only;
// production code must never import this module.
import { expect, vi } from "vitest";

import { FOUND, HOUR, setUpBreakScans } from "./break-scan-setup.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  titledItemFixture,
} from "./catalog-fixtures.js";
import { channelFixture } from "./channel-fixtures.js";
import {
  insertCollectionAssignment,
  insertScheduleEntries,
} from "./schedule-fixtures.js";

export const STAMP = { probed_file_size: 700, probed_file_modified_at: 1_600 };

/**
 * Starts the break scan setup with a channel that has commercials, one
 * assignment playing a collection of "a" and "b", and items "c" and "d" that no
 * channel plays.
 */
export async function setUpBreakScanChannel(maxRunning = 1) {
  /** The channels with commercials; a test empties it to take them away. */
  const channelIds = [channelFixture.id];
  const context = await setUpBreakScans({ maxRunning, channelIds });
  const { db, detector, breaks, clock, timers, service } = context;
  await db.insertInto("channels").values(channelFixture).execute();
  await db.insertInto("media_collections").values(collectionFixture).execute();
  await db
    .insertInto("media_items")
    .values(["c", "d"].map((id) => titledItemFixture(id, STAMP)))
    .execute();
  await insertCollectionAssignment(db);
  let members = 0;
  /** Adds an item to the end of the collection the channel plays. */
  const addToChannel = (id: string) =>
    db
      .insertInto("media_collection_items")
      .values({
        media_collection_id: collectionFixture.id,
        media_item_id: id,
        position: members++,
        created_at: FIXTURE_TIME,
      })
      .execute();
  await addToChannel("a");
  await addToChannel("b");
  let entries = 0;
  /** Schedules an item on a channel, hours from the fixture time. */
  const airs = (id: string, hours: number, channelId = channelFixture.id) =>
    insertScheduleEntries(db, [
      {
        mediaItemId: id,
        channelId,
        startsAt: FIXTURE_TIME + hours * HOUR,
        endsAt: FIXTURE_TIME + (hours + 1) * HOUR,
        sequenceNumber: entries++,
      },
    ]);
  const setItem = (id: string, values: object) =>
    db.updateTable("media_items").set(values).where("id", "=", id).execute();
  /**
   * Settles every check as it starts until none is under way and the catalog
   * has none left to start, so no wait has to guess when that is.
   */
  const checkAll = async () => {
    let settled = 0;
    await vi.waitFor(
      async () => {
        const started = detector.started.slice(settled);
        settled += started.length;
        for (const check of started) check.resolve(FOUND);
        const left = await breaks.findFilesLeft(channelIds, clock.now(), []);
        expect(left).toEqual([]);
        await expect(
          breaks.findNextRequested({
            channelIds,
            exceptIds: [],
            unreadableRootIds: [],
            isPaused: false,
            now: clock.now(),
          }),
        ).resolves.toBeUndefined();
        const items = await db.selectFrom("media_items").select("id").execute();
        for (const { id } of items) {
          expect((await service.read(id))?.request).toBeNull();
        }
      },
      { timeout: 4_000 },
    );
  };
  /** Lets the hour pass and the timer the idle service set go off. */
  const passAnHour = async () => {
    await vi.waitFor(() => expect(timers.delays).toContain(HOUR));
    clock.advance(HOUR);
    timers.fire(HOUR);
  };
  /** The items with a stored request. */
  const requested = async () =>
    (await db.selectFrom("media_break_requests").selectAll().execute()).map(
      (row) => row.media_item_id,
    );
  /** The items checked so far, in order. */
  const checked = () => detector.started.map(({ path }) => idOf(path));
  return {
    ...context,
    channelIds,
    addToChannel,
    airs,
    setItem,
    checkAll,
    passAnHour,
    requested,
    checked,
  };
}

/** The fixture item a path belongs to. */
export function idOf(path: string): string {
  return path.replace(/^.*\/|\.mkv$/g, "");
}
