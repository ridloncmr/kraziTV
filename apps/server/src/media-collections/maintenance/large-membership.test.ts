import { sql } from "kysely";
import { afterEach, expect, it } from "vitest";

import { ScheduleService } from "../../schedules/schedule-service.js";
import {
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { recordingLog } from "../../testing/recording-log.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { MediaCollectionRepository } from "../persistence/media-collection-repository.js";
import { CollectionMaintenance } from "./collection-maintenance.js";

afterEach(cleanUpTestEnvironment);

const IDS = Array.from(
  { length: 1_200 },
  (_, index) => `item-${String(index).padStart(4, "0")}`,
);

/**
 * Collects all but the first of 1,200 files into a folder collection, then
 * brings the first back, so the next pass moves every member. `steps` lists
 * the kinds of statement the pass runs on the membership, each with how many
 * turns the event loop had taken by then.
 */
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await insertTitledItems(db, IDS);
  const setRemoved = (removedAt: number | null) =>
    db
      .updateTable("media_items")
      .set({ removed_at: removedAt })
      .where("id", "=", "item-0000")
      .execute();
  await setRemoved(FIXTURE_TIME);
  const collections = new MediaCollectionRepository(db, {
    now: () => FIXTURE_TIME,
  });
  const { id } = await collections.createAutomatic("Everything", {
    kind: "folder",
    path: rootFixture.path,
  });
  await setRemoved(null);

  const steps: { kind: string; turn: number }[] = [];
  let turn = 0;
  let isDone = false;
  const count = () => {
    turn += 1;
    if (!isDone) setImmediate(count);
  };
  const counter = countQueries(db, ({ kind }) => {
    if (kind === "DeleteQueryNode" || kind === "InsertQueryNode") {
      steps.push({ kind, turn });
    }
  });
  const maintenance = new CollectionMaintenance({
    db: counter.db,
    schedules: new ScheduleService(counter.db, {
      now: () => FIXTURE_TIME + 1_000,
    }),
    log: recordingLog(),
  });
  return {
    db,
    steps,
    // Runs one pass while counting the event loop's turns.
    pass: async () => {
      setImmediate(count);
      await maintenance.request();
      isDone = true;
    },
    memberIds: async () =>
      (await collections.listMembers(id))?.map((member) => member.mediaItemId),
  };
}

it("lets the server work between the chunks of a large membership, which no reader sees half written", async () => {
  const { steps, pass, memberIds } = await setup();

  const passed = pass();
  // Asked for once the pass is under way, so it waits for the whole pass.
  await new Promise((resolve) => setImmediate(resolve));
  const seen = memberIds();
  await passed;

  expect(steps.map(({ kind }) => kind)).toEqual([
    "DeleteQueryNode",
    "InsertQueryNode",
    "InsertQueryNode",
    "InsertQueryNode",
  ]);
  expect(new Set(steps.map(({ turn }) => turn)).size).toBe(4);
  await expect(seen).resolves.toEqual(IDS);
  await expect(memberIds()).resolves.toEqual(IDS);
});

it("keeps the whole old membership when a pass dies between two chunks", async () => {
  const { db, steps, pass, memberIds } = await setup();
  await sql`
    create trigger fail_last_member
    before insert on media_collection_items
    when new.media_item_id = ${sql.lit(IDS.at(-1))}
    begin
      select raise(abort, 'simulated crash');
    end
  `.execute(db);

  await pass();

  expect(steps).toHaveLength(4);
  await expect(memberIds()).resolves.toEqual(IDS.slice(1));
  await expect(
    db
      .selectFrom("media_collections")
      .select(["updated_at", "maintained_at", "maintenance_error"])
      .executeTakeFirst(),
  ).resolves.toEqual({
    updated_at: FIXTURE_TIME,
    maintained_at: FIXTURE_TIME,
    maintenance_error: "simulated crash",
  });
});
