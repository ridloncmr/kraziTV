import type { PlayoutItem } from "@krazitv/krazi-brain";
import { afterEach, describe, expect, it } from "vitest";

import { FIXTURE_TIME } from "../../testing/catalog-fixtures.js";
import {
  dropSecondEpisode,
  openRacingSchedule,
  RACING_EPISODE_MS,
  racingRegenerator,
} from "../../testing/racing-schedule.js";
import { recordingLog } from "../../testing/recording-log.js";
import { readOnlyScheduleState } from "../../testing/schedule-fixtures.js";
import { createBarrier } from "../../testing/test-barrier.js";
import { cleanUpTestEnvironment } from "../../testing/test-environment.js";
import type { PlayoutSnapshotRead } from "../contracts.js";
import {
  readChannelStateAt,
  readFollowing,
  readTimeline,
} from "./playout-reads.js";
import { readPlayoutSnapshot } from "./playout-snapshot.js";

afterEach(cleanUpTestEnvironment);

const HOUR = RACING_EPISODE_MS;
const T0 = FIXTURE_TIME;
// Halfway through the first entry, so regeneration keeps it and rebuilds the rest.
const NOW = T0 + HOUR / 2;
const AIRING_ENTRY_ID = "original-001";
const FOLLOWING_COUNT = 3;

// Names a playout item by its entry, or as off-air time, which this schedule
// never derives.
function itemId(item: PlayoutItem | null): string {
  if (item === null) return "none";
  return item.type === "program" ? item.scheduleEntryId : "off_air";
}

// What a read observed, reduced to the revision and the entry IDs it paired with it.
interface Observed {
  scheduleRevision: number;
  entryIds: string[];
}

// The current-state read: the airing entry and the item that follows it.
const readChannelState =
  (channelId: string): PlayoutSnapshotRead<Observed> =>
  async (trx, scheduleRevision, anchorTime) => {
    const state = await readChannelStateAt(
      trx,
      { channelId, scheduleRevision, anchorTime },
      NOW,
    );
    if (state.kind !== "current") throw new Error(`no current: ${state.kind}`);
    return {
      scheduleRevision: state.scheduleRevision,
      entryIds: [itemId(state.currentItem), itemId(state.nextItem)],
    };
  };

// The following read: the items after the airing entry, used as the cursor.
const readFollowingItems =
  (channelId: string): PlayoutSnapshotRead<Observed> =>
  async (trx, scheduleRevision, anchorTime) => {
    const following = await readFollowing(
      trx,
      { channelId, scheduleRevision, anchorTime },
      { kind: "program", scheduleEntryId: AIRING_ENTRY_ID, position: 0 },
      FOLLOWING_COUNT,
    );
    if (following.status !== "selected") {
      throw new Error(`not selected: ${following.status}`);
    }
    return {
      scheduleRevision: following.scheduleRevision,
      entryIds: following.items.map(itemId),
    };
  };

// The window read: every playable item in the three hours from T0.
const readWindow =
  (channelId: string): PlayoutSnapshotRead<Observed> =>
  async (trx, scheduleRevision, anchorTime) => {
    const items = await readTimeline(
      trx,
      { channelId, scheduleRevision, anchorTime },
      T0,
      T0 + 3 * HOUR,
    );
    return { scheduleRevision, entryIds: items.map(itemId) };
  };

const READS = [
  {
    name: "current-state",
    read: readChannelState,
    before: ["original-001", "original-002"],
    after: ["original-001", "regenerated-001"],
  },
  {
    name: "following",
    read: readFollowingItems,
    before: ["original-002", "original-003", "original-004"],
    after: ["regenerated-001", "regenerated-002", "regenerated-003"],
  },
  {
    name: "window",
    read: readWindow,
    before: ["original-001", "original-002", "original-003"],
    after: ["original-001", "regenerated-001", "regenerated-002"],
  },
] as const;

/**
 * Races a reader on the second connection against regeneration on the
 * writer, which keeps the airing `original-001` and rebuilds the rest.
 */
async function setup() {
  const {
    writer,
    other: reader,
    channelId,
    scheduleRevision: revisionBefore,
  } = await openRacingSchedule();
  const regenerate = async () => {
    await dropSecondEpisode(writer);
    await racingRegenerator(writer, NOW).regenerate(channelId, recordingLog());
    return (await readOnlyScheduleState(writer)).schedule_revision;
  };
  return { reader, channelId, regenerate, revisionBefore };
}

describe("readPlayoutSnapshot across two connections", () => {
  describe.each(READS)("the $name read", ({ read, before, after }) => {
    it("returns the old revision with old IDs when regeneration commits mid-read", async () => {
      const { reader, channelId, regenerate, revisionBefore } = await setup();
      const barrier = createBarrier();

      const reading = readPlayoutSnapshot(
        reader,
        channelId,
        NOW,
        { coverage: { kind: "none" }, afterRevisionRead: () => barrier.wait() },
        read(channelId),
      );
      await barrier.reached;
      const revisionAfter = await regenerate();
      barrier.release();

      expect(revisionAfter).toBeGreaterThan(revisionBefore);
      await expect(reading).resolves.toEqual({
        kind: "ok",
        scheduleRevision: revisionBefore,
        fallsShort: false,
        value: { scheduleRevision: revisionBefore, entryIds: before },
      });
    });

    it("returns the new revision with new IDs when regeneration commits first", async () => {
      const { reader, channelId, regenerate } = await setup();
      const revisionAfter = await regenerate();

      await expect(
        readPlayoutSnapshot(
          reader,
          channelId,
          NOW,
          { coverage: { kind: "none" } },
          read(channelId),
        ),
      ).resolves.toEqual({
        kind: "ok",
        scheduleRevision: revisionAfter,
        fallsShort: false,
        value: { scheduleRevision: revisionAfter, entryIds: after },
      });
    });
  });
});
