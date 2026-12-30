import { afterEach, describe, expect, it } from "vitest";

import { itemSource } from "../../testing/assignment-bodies.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { insertMixedAssignment } from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import type { AssignmentSettings, MemberSource } from "../contracts.js";
import { AssignmentRepository } from "../persistence/assignment-repository.js";
import { createAssignments } from "./create-assignments.js";

afterEach(cleanUpTestEnvironment);

function show(...members: MemberSource[]): AssignmentSettings {
  return {
    name: null,
    participation: "default",
    playbackMode: null,
    ordinaryStretch: { kind: "programs", count: 1 },
    marathonStretch: null,
    members,
  };
}

// The fixture channel already playing `playing` in one show, over a catalog
// that also holds `picks`.
async function setup(playing: string[], picks: string[]) {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await insertTitledItems(db, [...playing, ...picks]);
  await insertMixedAssignment(db, "playing", playing.map(itemSource));
  return db;
}

describe("createAssignments", () => {
  it("does not read the channel's members again for every show in it", async () => {
    const playing = Array.from({ length: 1_000 }, (_, i) => `film-${i}`);
    const picks = Array.from({ length: 100 }, (_, i) => `pick-${i}`);
    const counted = countQueries(await setup(playing, picks));

    await createAssignments(
      new AssignmentRepository(counted.db),
      counted.db,
      channelFixture.id,
      picks.map((id) => show(itemSource(id))),
      FIXTURE_TIME,
    );

    // A few rows for each new show, none for a film already playing.
    expect(counted.rows()).toBeLessThan(playing.length);
  });

  it.each<[string, AssignmentSettings[], object]>([
    [
      "a playing file before a later show's unknown one",
      [
        show(itemSource("pick")),
        show(itemSource("film")),
        show(itemSource("lost")),
      ],
      {
        index: 1,
        refusal: { kind: "member_assigned", member: itemSource("film") },
      },
    ],
    [
      "an unknown file before a later show's playing one",
      [show(itemSource("pick"), itemSource("lost")), show(itemSource("film"))],
      {
        index: 0,
        refusal: { kind: "unknown_media_item", mediaItemId: "lost" },
      },
    ],
    [
      "within one show, an unknown collection before a playing file",
      [
        show(itemSource("film"), {
          kind: "collection",
          mediaCollectionId: collectionFixture.id,
        }),
      ],
      { index: 0, refusal: { kind: "unknown_collection" } },
    ],
  ])("names %s, and writes nothing", async (_, settings, refused) => {
    const db = await setup(["film"], ["pick"]);

    await expect(
      createAssignments(
        new AssignmentRepository(db),
        db,
        channelFixture.id,
        settings,
        FIXTURE_TIME,
      ),
    ).rejects.toMatchObject(refused);

    await expect(
      db.selectFrom("programming_source_assignments").select("id").execute(),
    ).resolves.toEqual([{ id: "playing" }]);
  });
});
