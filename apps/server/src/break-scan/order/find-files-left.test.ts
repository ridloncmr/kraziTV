import { afterEach, describe, expect, it } from "vitest";

import { loadReservations } from "../../reservations/persistence/reservation-rows.js";
import { loadProgrammingAssignments } from "../../schedules/persistence/assignment-sources.js";
import {
  FIXTURE_TIME,
  rootFixture,
  insertTitledItems,
} from "../../testing/catalog-fixtures.js";
import {
  assignmentMemberFixture,
  channelFixture,
} from "../../testing/channel-fixtures.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
} from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { findChannelShows } from "./find-channel-shows.js";
import { findFilesLeft } from "./find-files-left.js";

afterEach(cleanUpTestEnvironment);

const COLLECTION_SIZE = 600;
/** Two collections and two single items. */
const LIBRARY_SIZE = 2 * COLLECTION_SIZE + 2;

/**
 * Catalogs a library the channel plays whole: one collection and one item by
 * assignments, the other collection and item by reservations. One more item is
 * played by nothing.
 */
async function setUpLibrary() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("channels").values(channelFixture).execute();
  await insertTitledItems(db, ["single", "special", "unplayed"]);
  const lengths = Array.from({ length: COLLECTION_SIZE }, () => 3_600_000);
  await insertCollectionOfItems(db, "assigned", lengths);
  await insertCollectionOfItems(db, "reserved", lengths);
  await insertCollectionAssignment(db, { mediaCollectionId: "assigned" });
  await db
    .insertInto("programming_assignment_members")
    .values({
      ...assignmentMemberFixture,
      position: 1,
      source_kind: "media_item",
      media_collection_id: null,
      media_item_id: "single",
    })
    .execute();
  const reservation = {
    channel_id: channelFixture.id,
    starts_at: FIXTURE_TIME,
    ends_at: FIXTURE_TIME + 1,
    end_kind: "explicit" as const,
    created_at: FIXTURE_TIME,
    updated_at: FIXTURE_TIME,
  };
  await db
    .insertInto("reservations")
    .values([
      {
        ...reservation,
        id: "collection",
        source_kind: "collection",
        media_collection_id: "reserved",
        playback_mode: "chronological",
      },
      {
        ...reservation,
        id: "items",
        starts_at: FIXTURE_TIME + 1,
        ends_at: FIXTURE_TIME + 2,
        source_kind: "media_items",
        media_collection_id: null,
        playback_mode: null,
      },
    ])
    .execute();
  await db
    .insertInto("reservation_items")
    .values({ reservation_id: "items", position: 0, media_item_id: "special" })
    .execute();
  return db;
}

describe("findChannelShows", () => {
  it("lists what scheduling resolves for the channel, and nothing else", async () => {
    const db = await setUpLibrary();
    const assignments = await loadProgrammingAssignments(db, channelFixture.id);
    const reservations = await loadReservations(
      db,
      channelFixture.id,
      FIXTURE_TIME,
    );
    const scheduled = [
      ...assignments.flatMap(({ members }) =>
        members.flatMap((member) =>
          member.kind === "collection" ? member.members : [member.media],
        ),
      ),
      ...reservations.flatMap(({ source }) =>
        source.kind === "collection" ? source.members : source.items,
      ),
    ].map(({ id }) => id);

    const shows = await findChannelShows(db, [channelFixture.id], FIXTURE_TIME);

    expect(shows).toHaveLength(LIBRARY_SIZE);
    expect(shows).toEqual(scheduled);
  });
});

describe("findFilesLeft", () => {
  it("lets the server do other work between its reads of a large library", async () => {
    const db = await setUpLibrary();
    let turns = 0;
    let isDone = false;
    const count = () => {
      turns += 1;
      if (!isDone) setImmediate(count);
    };
    setImmediate(count);

    const left = await findFilesLeft(db, [channelFixture.id], FIXTURE_TIME, []);
    isDone = true;

    expect(left).toHaveLength(LIBRARY_SIZE);
    // One before each of three chunks of files, and more before other reads.
    expect(turns).toBeGreaterThanOrEqual(5);
  });
});
