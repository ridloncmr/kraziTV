// A removal's purge deletes programs that aired, and the rotation still counts
// them: what a removal schedules is what any later regeneration schedules.
import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import SqliteDatabase from "better-sqlite3";
import { sql, type Updateable } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { resolveDatabasePath } from "../config/data-directory.js";
import type { ProgrammingSourceAssignmentTable } from "../database/schema/programming-source-assignment-table.js";
import { send } from "../testing/api-requests.js";
import { collectionAssignment } from "../testing/assignment-bodies.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { recordingLog } from "../testing/recording-log.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
  readBlocks,
  readScheduleEntries,
} from "../testing/schedule-fixtures.js";
import {
  startScheduleScenarioServer,
  startScheduleServer,
} from "../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const T0 = FIXTURE_TIME;
const CHANNEL_ID = channelFixture.id;
const ASSIGNMENTS_URL = `/channels/${CHANNEL_ID}/programming-assignments`;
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

type Step = (started: Started) => Promise<void>;

// Takes the first show out of the lineup, or puts it back, as an edit does.
async function setParticipation(
  { db, regenerate }: Started,
  participation: "default" | "rule_only",
) {
  await db
    .updateTable("programming_source_assignments")
    .set({ participation })
    .where("id", "=", "assignment-office")
    .execute();
  await regenerate();
}

// Reads the first show's programs in airing order.
async function readOffice(db: Started["db"]) {
  return (await readScheduleEntries(db, CHANNEL_ID)).filter(
    (entry) => entry.media_collection_id === "office",
  );
}

// Moves the clock to the end of the first show's program number `count`.
async function airOfficeThrough({ db, clock }: Started, count: number) {
  const last = (await readOffice(db))[count - 1];
  clock.set(last?.ends_at ?? 0);
}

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

// Deletes media items the way Media Library does, and purges them.
async function remove(
  { server, dependencies }: Pick<Started, "server" | "dependencies">,
  mediaItemIds: readonly string[],
  airing: "finish" | "interrupt" = "finish",
) {
  const { status } = await send(server, "POST", "/catalog-removals", {
    target: { mediaItemIds },
    airing,
  });
  expect(status).toBe(200);
  await dependencies.catalogRemovals.purge(recordingLog());
}

// Waits until a transaction of the server holds write authority. Asks in one
// synchronous step, so asking never makes that transaction wait.
async function writeAuthorityTaken(dataDirectory: string) {
  const probe = new SqliteDatabase(resolveDatabasePath(dataDirectory), {
    timeout: 0,
  });
  try {
    for (;;) {
      probe.exec("begin immediate; rollback");
      await yieldToEventLoop();
    }
  } catch (error) {
    expect(error).toMatchObject({ code: "SQLITE_BUSY" });
  } finally {
    probe.close();
  }
}

describe("turns after a catalog removal", () => {
  it.each([
    { ordinary_kind: "programs", ordinary_min: 3 },
    { ordinary_kind: "airtime", ordinary_min: 60 },
  ] as const)(
    "regenerates the same schedule after a program of a turn of $ordinary_min $ordinary_kind was deleted",
    async (stretch) => {
      const started = await startThreeShows(stretch);
      const { db, clock, regenerate } = started;
      const [first] = await readTurns(db);
      // The first turn's second episode is airing.
      clock.set(T0 + 30 * MINUTE);
      await remove(started, [first?.mediaItemId ?? ""]);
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
    const started = await startThreeShows();
    const { db, clock } = started;
    const before = await readTurns(db);
    // The second turn's first episode is airing, and the first turn is over.
    clock.set(T0 + 70 * MINUTE);
    await remove(
      started,
      before.slice(0, 3).map(({ mediaItemId }) => mediaItemId),
    );

    await remove(started, [before[3]?.mediaItemId ?? ""], "interrupt");

    const after = await readTurns(db);
    // The interrupted turn is drawn again, and the round goes on after it.
    expect(after.slice(0, 6).map(({ assignmentId }) => assignmentId)).toEqual(
      before.slice(3, 9).map(({ assignmentId }) => assignmentId),
    );
    expect(after[0]).toMatchObject({ startsAt: T0 + 70 * MINUTE, round: 1 });
  });

  it("resumes a show at its next program after several that aired were deleted", async () => {
    const started = await startThreeShows();
    const { db, clock, regenerate } = started;
    const before = await readTurns(db);
    // The show's second episode is airing and finishes; its first is purged.
    clock.set(T0 + 30 * MINUTE);

    await remove(
      started,
      before.slice(0, 2).map(({ mediaItemId }) => mediaItemId),
    );

    const scheduled = await readTurns(db);
    expect(scheduled[1]).toEqual(before[2]);
    // Another removal purges the second, and nothing moves.
    clock.set(T0 + 50 * MINUTE);
    await remove(started, [before[8]?.mediaItemId ?? ""]);
    const purged = await readTurns(db);
    expect(purged[0]).toEqual(before[2]);
    await regenerate();
    await expect(readTurns(db)).resolves.toEqual(purged);
  });

  // Nothing of the show is ahead when its files go, so regeneration has no
  // deleted program to restore its progress from.
  it.each<{ name: string; airFirst?: Step; leave: Step; comeBack: Step }>([
    {
      name: "that rested",
      leave: (started) => setParticipation(started, "rule_only"),
      comeBack: (started) => setParticipation(started, "default"),
    },
    {
      name: "taken off the channel and added again",
      leave: async ({ server }) => {
        const url = `${ASSIGNMENTS_URL}/assignment-office`;
        expect((await send(server, "DELETE", url)).status).toBeLessThan(300);
      },
      comeBack: async ({ server }) => {
        const body = collectionAssignment("office");
        const { status } = await send(server, "POST", ASSIGNMENTS_URL, body);
        expect(status).toBe(201);
      },
    },
    {
      name: "that rested after a restart from the beginning",
      // Episodes 4 to 6 stay in the catalog and aired only before the restart.
      airFirst: async (started) => {
        await airOfficeThrough(started, 6);
        const { status } = await send(
          started.server,
          "POST",
          `${ASSIGNMENTS_URL}/assignment-office/progress-reset`,
          { mediaCollectionId: "office" },
        );
        expect(status).toBeLessThan(300);
      },
      leave: (started) => setParticipation(started, "rule_only"),
      comeBack: (started) => setParticipation(started, "default"),
    },
  ])(
    "resumes a show $name at its next program after the last turn's were deleted",
    async ({ airFirst, leave, comeBack }) => {
      const started = await startThreeShows();
      const { db, regenerate } = started;
      await airFirst?.(started);
      await airOfficeThrough(started, airFirst === undefined ? 3 : 9);
      await leave(started);
      const lastTurn = (await readOffice(db)).slice(-3);
      expect(lastTurn.map((entry) => entry.media_item_id)).toEqual([
        "office-1",
        "office-2",
        "office-3",
      ]);

      await remove(started, ["office-1", "office-2", "office-3"]);
      await comeBack(started);

      const scheduled = await readTurns(db);
      const ahead = (await readOffice(db)).filter(
        (entry) => entry.starts_at >= (lastTurn[2]?.ends_at ?? 0),
      );
      expect(ahead.slice(0, 3).map((entry) => entry.media_item_id)).toEqual([
        "office-4",
        "office-5",
        "office-6",
      ]);
      await regenerate();
      await expect(readTurns(db)).resolves.toEqual(scheduled);
    },
  );

  // All of them aired by the end of the first show's third episode.
  const FIRST_REMOVAL = ["office-1", "office-3"];
  const SECOND_REMOVAL = ["office-2", "parks-2"];

  it("applies two removals that overlap one after the other", async () => {
    const started = await startThreeShows();
    const { db, clock, regenerate } = started;
    await airOfficeThrough(started, 3);

    await Promise.all([
      remove(started, FIRST_REMOVAL),
      remove(started, SECOND_REMOVAL),
    ]);

    const scheduled = await readTurns(db);
    const ahead = (await readOffice(db)).filter(
      (entry) => entry.starts_at >= clock.now(),
    );
    expect(ahead[0]?.media_item_id).toBe("office-4");
    await regenerate();
    await expect(readTurns(db)).resolves.toEqual(scheduled);
  });

  it("stands when its purge fails partway, and a restart purges the rest", async () => {
    const started = await startThreeShows();
    const { server, db, dataDirectory, clock, dependencies } = started;
    await db
      .insertInto("channels")
      .values({ ...channelFixture, id: "second", number: "9", name: "Second" })
      .execute();
    await insertCollectionAssignment(db, {
      id: "second-office",
      channelId: "second",
      mediaCollectionId: "office",
    });
    await dependencies.schedules.regenerate("second", recordingLog());
    await airOfficeThrough(started, 3);
    const mediaItemIds = ["office-1", "office-2", "office-3"];
    const now = clock.now();
    // What each channel still has of the removed files, all of it aired.
    const readRemoved = (from: Started["db"]) =>
      from
        .selectFrom("schedule_entries")
        .select("channel_id")
        .distinct()
        .where("media_item_id", "in", mediaItemIds)
        .execute();
    const readAhead = async (from: Started["db"]) => {
      const entries = await from
        .selectFrom("schedule_entries")
        .select(["channel_id", "media_item_id", "starts_at"])
        .where("ends_at", ">", now)
        .orderBy("channel_id")
        .orderBy("starts_at")
        .execute();
      return entries;
    };
    await sql`
      create trigger fail_purge before delete on schedule_entries
      when old.channel_id = 'second' and old.ends_at <= ${sql.lit(now)}
      begin select raise(abort, 'injected failure'); end
    `.execute(db);

    await remove(started, mediaItemIds);

    await expect(readRemoved(db)).resolves.toEqual([{ channel_id: "second" }]);
    const listed = await send(server, "GET", "/media-items?limit=100");
    expect(JSON.stringify(listed.body)).not.toContain('"office-1"');
    const ahead = await readAhead(db);
    expect(ahead.length).toBeGreaterThan(0);
    for (const { media_item_id: id } of ahead) {
      expect(mediaItemIds).not.toContain(id);
    }
    await sql`drop trigger fail_purge`.execute(db);
    await server.close();

    const restarted = await startScheduleServer(
      dataDirectory,
      clock,
      "restart",
    );
    await expect(readRemoved(restarted.db)).resolves.toEqual([]);
    await expect(
      restarted.db
        .selectFrom("media_items")
        .select("id")
        .where("id", "in", mediaItemIds)
        .execute(),
    ).resolves.toEqual([]);
    const after = await readAhead(restarted.db);
    expect(after.slice(0, ahead.length)).toEqual(ahead);
  });

  it("leaves nothing of a removal the server is closed in, which a restart can do again", async () => {
    const started = await startThreeShows();
    const { server, db, dataDirectory, clock } = started;
    // A removal lets other work run only between two channels' schedules.
    await db
      .insertInto("channels")
      .values({ ...channelFixture, id: "second", number: "9", name: "Second" })
      .execute();
    await insertCollectionAssignment(db, {
      id: "second-office",
      channelId: "second",
      mediaCollectionId: "office",
    });
    await airOfficeThrough(started, 3);
    const mediaItemIds = ["office-1", "office-2", "office-3"];
    const before = await readTurns(db);

    const removal = send(server, "POST", "/catalog-removals", {
      target: { mediaItemIds },
    });
    await writeAuthorityTaken(dataDirectory);
    await server.close();

    expect((await removal).status).toBe(500);
    const restarted = await startScheduleServer(
      dataDirectory,
      clock,
      "restart",
    );
    const kept = await readTurns(restarted.db);
    expect(kept.slice(0, before.length)).toEqual(before);
    await remove(restarted, mediaItemIds);
    const ahead = (await readOffice(restarted.db)).filter(
      (entry) => entry.starts_at >= clock.now(),
    );
    expect(ahead[0]?.media_item_id).toBe("office-4");
  });
});
