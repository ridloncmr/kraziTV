// A removal's purge deletes programs that aired, and the rotation still counts
// them: what a removal schedules is what any later regeneration schedules.
import type { Updateable } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { ProgrammingSourceAssignmentTable } from "../database/schema/programming-source-assignment-table.js";
import { send } from "../testing/api-requests.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { recordingLog } from "../testing/recording-log.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
  readBlocks,
  readScheduleEntries,
} from "../testing/schedule-fixtures.js";
import { startScheduleScenarioServer } from "../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const T0 = FIXTURE_TIME;
const CHANNEL_ID = channelFixture.id;
const SHOWS = ["office", "parks", "scrubs"];

// Schedules three shows of nine 20-minute episodes, an hour a turn.
async function startThreeShows(
  stretch: Updateable<ProgrammingSourceAssignmentTable> = {
    ordinary_kind: "programs",
    ordinary_min: 3,
  },
) {
  const started = await startScheduleScenarioServer({
    items: [],
    source: null,
  });
  const { db, dependencies } = started;
  for (const id of SHOWS) {
    await insertCollectionOfItems(db, id, Array(9).fill(20 * MINUTE));
    await insertCollectionAssignment(db, {
      id: `assignment-${id}`,
      mediaCollectionId: id,
    });
  }
  await db.updateTable("programming_source_assignments").set(stretch).execute();
  const regenerate = () =>
    dependencies.schedules.regenerate(CHANNEL_ID, recordingLog());
  await regenerate();
  return { ...started, regenerate };
}

type Started = Awaited<ReturnType<typeof startThreeShows>>;

// Reads what airs when, and whose turn of which round it airs in.
async function readTurns(db: Started["db"]) {
  const blocks = new Map(
    (await readBlocks(db)).map((block) => [block.id, block]),
  );
  return (await readScheduleEntries(db, CHANNEL_ID)).map((entry) => {
    const block = blocks.get(entry.programming_block_id ?? "");
    return {
      mediaItemId: entry.media_item_id,
      startsAt: entry.starts_at,
      assignmentId: block?.assignment_id,
      round: block?.round_number,
    };
  });
}

// Deletes media items the way Media Library does.
async function remove(
  server: Started["server"],
  mediaItemIds: readonly string[],
  airing: "finish" | "interrupt" = "finish",
) {
  const { status } = await send(server, "POST", "/catalog-removals", {
    target: { mediaItemIds },
    airing,
  });
  expect(status).toBe(200);
}

describe("turns after a catalog removal", () => {
  it.each([
    { ordinary_kind: "programs", ordinary_min: 3 },
    { ordinary_kind: "airtime", ordinary_min: 60 },
  ] as const)(
    "regenerates the same schedule after a program of a turn of $ordinary_min $ordinary_kind was deleted",
    async (stretch) => {
      const { server, db, clock, regenerate } = await startThreeShows(stretch);
      const [first] = await readTurns(db);
      // The first turn's second episode is airing.
      clock.set(T0 + 30 * MINUTE);
      await remove(server, [first?.mediaItemId ?? ""]);
      const scheduled = await readTurns(db);

      await regenerate();

      // The turn stays three programs long, so the shows after it keep their times.
      await expect(readTurns(db)).resolves.toEqual(scheduled);
      expect(scheduled[2]).toMatchObject({
        startsAt: T0 + 60 * MINUTE,
        round: 1,
      });
      expect(scheduled[2]?.assignmentId).not.toBe(first?.assignmentId);
    },
  );

  it("gives no show a second turn in a round after every program of its first was deleted", async () => {
    const { server, db, clock } = await startThreeShows();
    const before = await readTurns(db);
    // The second turn's first episode is airing, and the first turn is over.
    clock.set(T0 + 70 * MINUTE);
    await remove(
      server,
      before.slice(0, 3).map(({ mediaItemId }) => mediaItemId),
    );

    await remove(server, [before[3]?.mediaItemId ?? ""], "interrupt");

    const after = await readTurns(db);
    // The interrupted turn is drawn again, and the round goes on after it.
    expect(after.slice(0, 6).map(({ assignmentId }) => assignmentId)).toEqual(
      before.slice(3, 9).map(({ assignmentId }) => assignmentId),
    );
    expect(after[0]).toMatchObject({ startsAt: T0 + 70 * MINUTE, round: 1 });
  });
  it("resumes a show at its next program after several that aired were deleted", async () => {
    const { server, db, clock, regenerate } = await startThreeShows();
    const before = await readTurns(db);
    // The show's second episode is airing and finishes; its first is purged.
    clock.set(T0 + 30 * MINUTE);

    await remove(
      server,
      before.slice(0, 2).map(({ mediaItemId }) => mediaItemId),
    );

    const scheduled = await readTurns(db);
    expect(scheduled[1]).toEqual(before[2]);
    // Another removal purges the second, and nothing moves.
    clock.set(T0 + 50 * MINUTE);
    await remove(server, [before[8]?.mediaItemId ?? ""]);
    const purged = await readTurns(db);
    expect(purged[0]).toEqual(before[2]);
    await regenerate();
    await expect(readTurns(db)).resolves.toEqual(purged);
  });
});
