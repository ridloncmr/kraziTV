import {
  type Kysely,
  type RootOperationNode,
  SelectQueryNode,
  sql,
} from "kysely";
import { afterEach, expect, it } from "vitest";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { ScheduleService } from "../../schedules/schedule-service.js";
import {
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { recordingLog } from "../../testing/recording-log.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
} from "../../testing/schedule-fixtures.js";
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

const FOLDER = { kind: "folder", path: rootFixture.path } as const;

/**
 * Runs maintenance passes over `db`. `steps` lists the statements `nameStep`
 * names, each with how many turns the event loop had taken by then, so two
 * on the same turn ran without the server getting to do anything between.
 */
function watchPasses(
  db: Kysely<DatabaseSchema>,
  nameStep: (node: RootOperationNode) => string | undefined,
) {
  const steps: { name: string; turn: number }[] = [];
  let turn = 0;
  const counter = countQueries(db, (node) => {
    const name = nameStep(node);
    if (name !== undefined) steps.push({ name, turn });
  });
  const maintenance = new CollectionMaintenance({
    db: counter.db,
    schedules: new ScheduleService(counter.db, {
      now: () => FIXTURE_TIME + 1_000,
    }),
    log: recordingLog(),
  });
  return {
    steps,
    // Runs one pass while counting the event loop's turns.
    pass: async () => {
      let isDone = false;
      const count = () => {
        turn += 1;
        if (!isDone) setImmediate(count);
      };
      setImmediate(count);
      await maintenance.request();
      isDone = true;
    },
  };
}

// Whether a statement reads `table`, leaving out one that only joins it.
function reads(node: RootOperationNode, table: string): boolean {
  return (
    SelectQueryNode.is(node) &&
    JSON.stringify(node.from).includes(JSON.stringify(table))
  );
}

/** Asserts `steps` ran in the order `names` gives, each on a turn of its own. */
function expectOwnTurns(
  steps: readonly { name: string; turn: number }[],
  names: readonly string[],
) {
  expect(steps.map(({ name }) => name)).toEqual(names);
  expect(new Set(steps.map(({ turn }) => turn)).size).toBe(names.length);
}

/**
 * Collects all but the first of 1,200 files into a folder collection, then
 * brings the first back, so the next pass moves every member. `steps` holds
 * the last read before matching, then each write to the membership.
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
  const { id } = await collections.createAutomatic("Everything", FOLDER);
  await setRemoved(null);

  const { steps, pass } = watchPasses(db, (node) => {
    if (reads(node, "media_collection_exclusions")) return "match";
    if (node.kind === "DeleteQueryNode") return "delete";
    if (node.kind === "InsertQueryNode") return "insert";
    return undefined;
  });
  return {
    db,
    steps,
    pass,
    memberIds: async () =>
      (await collections.listMembers(id))?.map((member) => member.mediaItemId),
  };
}

it("lets the server work between matching, deleting, and each chunk of a large membership, which no reader sees half written", async () => {
  const { steps, pass, memberIds } = await setup();

  const passed = pass();
  // Asked for once the pass is under way, so it waits for the whole pass.
  await new Promise((resolve) => setImmediate(resolve));
  const seen = memberIds();
  await passed;

  expectOwnTurns(steps, ["match", "delete", "insert", "insert", "insert"]);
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

  expect(steps).toHaveLength(5);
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

it("lets the server work between collections when nothing changed", async () => {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await insertTitledItems(db, ["a", "b"]);
  const collections = new MediaCollectionRepository(db);
  for (const name of ["One", "Two", "Three"]) {
    await collections.createAutomatic(name, FOLDER);
  }
  const { steps, pass } = watchPasses(db, (node) => {
    if (reads(node, "media_items")) return "library";
    if (reads(node, "media_collection_items")) return "members";
    if (node.kind === "DeleteQueryNode") return "delete";
    return undefined;
  });

  await pass();

  expectOwnTurns(steps, ["library", "members", "members", "members"]);
});

it("works out each playback order once however many channels follow it, and lets the server work between them", async () => {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  // Disabled, so the pass that records the orders generates nothing.
  const channelIds = [channelFixture.id, "second"];
  await db
    .insertInto("channels")
    .values(
      channelIds.map((id, index) => ({
        ...channelFixture,
        id,
        number: String(index + 1),
        enabled: 0,
      })),
    )
    .execute();
  for (const id of ["one", "two", "three"]) {
    await insertCollectionOfItems(db, id, [7_200_000]);
    for (const channelId of channelIds) {
      await insertCollectionAssignment(db, {
        id: `${channelId}-${id}`,
        channelId,
        mediaCollectionId: id,
        playbackMode: "episode",
      });
    }
  }
  const { steps, pass } = watchPasses(db, (node) =>
    reads(node, "media_items") ? "order" : undefined,
  );
  await pass();
  steps.splice(0);

  await pass();

  expectOwnTurns(steps, ["order", "order", "order"]);
});
