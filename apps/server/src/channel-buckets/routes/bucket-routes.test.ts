import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { channelBucketsMigration } from "../../database/migrations/052-channel-buckets.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { loadConfigurationRevision } from "../../schedules/persistence/assignment-sources.js";
import { ScheduleService } from "../../schedules/schedule-service.js";
import { send } from "../../testing/api-requests.js";
import { captureLogLines } from "../../testing/captured-log-lines.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  minutesAfterFixtureTime,
} from "../../testing/catalog-fixtures.js";
import {
  putBucket,
  readBucketFingerprint,
} from "../../testing/bucket-requests.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { expectRefusal } from "../../testing/refusal-details.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
  readOnlyScheduleState,
  readScheduleEntries,
  readScheduleShape,
  seedScheduleScenario,
} from "../../testing/schedule-fixtures.js";
import { startScheduleScenarioServer } from "../../testing/schedule-server.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../testing/test-environment.js";
import { resolveBuckets } from "../persistence/resolve-buckets.js";

afterEach(cleanUpTestEnvironment);

const CHANNEL_ID = channelFixture.id;
const BUCKETS_URL = `/channels/${CHANNEL_ID}/buckets`;
const COMMERCIALS_URL = `${BUCKETS_URL}/commercial`;
const LATE_NIGHT = { startMinute: 22 * 60, endMinute: 4 * 60 };

function collectionMember(mediaCollectionId = "ads") {
  return { source: { kind: "collection", mediaCollectionId }, hours: null };
}

function itemMember(mediaItemId: string) {
  return { source: { kind: "media_item", mediaItemId }, hours: null };
}

/** A channel airing its first episode, 22 minutes long, with an `ads` collection to put in buckets. */
async function midEpisode() {
  const context = await startScheduleScenarioServer();
  await insertCollectionOfItems(context.db, "ads", [30_000, 30_000]);
  context.clock.set(minutesAfterFixtureTime(10));
  return context;
}

/** Reads what a write that regenerates advances. */
async function readRevisions(db: Kysely<DatabaseSchema>) {
  return {
    schedule: (await readOnlyScheduleState(db)).schedule_revision,
    configuration: await loadConfigurationRevision(db, CHANNEL_ID),
  };
}

// Every regenerated entry gets a new sequence number, though it keeps its ID
// when it airs the same program at the same time.
async function entrySequence(db: Kysely<DatabaseSchema>, channelId: string) {
  return (await readScheduleEntries(db, channelId)).map(
    ({ sequence_number }) => sequence_number,
  );
}

describe("channel bucket routes", () => {
  it("answers a write with what it saved, and lists the bucket among the six with what it can air", async () => {
    const { server } = await midEpisode();
    const members = [
      itemMember("ads-2"),
      { ...collectionMember(), hours: LATE_NIGHT },
    ];

    await expect(putBucket(server, COMMERCIALS_URL, members)).resolves.toEqual({
      status: 200,
      body: { bucket: "commercial", members },
    });

    await expect(send(server, "GET", BUCKETS_URL)).resolves.toEqual({
      status: 200,
      body: [
        {
          bucket: "commercial",
          fingerprint: expect.any(String) as string,
          // Both members hold `ads-2`, which counts once.
          clipCount: 2,
          totalDurationMs: 60_000,
          members: [
            {
              ...members[0],
              name: "ads-2",
              itemCount: 1,
              clipCount: 1,
              tooShortCount: 0,
            },
            {
              ...members[1],
              name: "ads",
              itemCount: 2,
              clipCount: 2,
              tooShortCount: 0,
            },
          ],
        },
        ...["filler", "promo", "bumper", "station_id", "infomercial"].map(
          (bucket) => ({
            bucket,
            fingerprint: expect.any(String) as string,
            clipCount: 0,
            totalDurationMs: 0,
            members: [],
          }),
        ),
      ],
    });
  });

  it("counts what the resolver gives, leaving out a file that is missing or too short", async () => {
    const { server, db } = await midEpisode();
    await insertCollectionOfItems(db, "mixed", [15_000, 2_000, 45_000]);
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "=", "mixed-3")
      .execute();
    await putBucket(server, COMMERCIALS_URL, [
      collectionMember(),
      collectionMember("mixed"),
    ]);

    const [resolved] = await db
      .transaction()
      .execute((trx) => resolveBuckets(trx, CHANNEL_ID));
    const lengths = resolved?.clips.map((clip) => clip.durationMs) ?? [];
    expect(lengths).toEqual([30_000, 30_000, 15_000]);

    await expect(send(server, "GET", BUCKETS_URL)).resolves.toMatchObject({
      body: [
        {
          clipCount: lengths.length,
          totalDurationMs: 75_000,
          members: resolved?.members,
        },
        {},
        {},
        {},
        {},
        {},
      ],
    });
  });

  it("takes a member without hours as one that may air any time", async () => {
    const { server } = await midEpisode();
    const { source } = collectionMember();

    await expect(
      putBucket(server, COMMERCIALS_URL, [{ source }]),
    ).resolves.toMatchObject({ body: { members: [{ source, hours: null }] } });
  });

  it("refuses an unknown channel and an unknown bucket", async () => {
    const { server } = await midEpisode();
    const body = { fingerprint: "any", members: [collectionMember()] };

    for (const { status, body: refused } of [
      await send(server, "GET", "/channels/missing/buckets"),
      await send(server, "PUT", "/channels/missing/buckets/promo", body),
    ]) {
      expect(status).toBe(404);
      expectRefusal(refused, "channel_not_found", { channelId: "missing" });
    }
    for (const bucket of ["show", "nope"]) {
      const response = await send(
        server,
        "PUT",
        `${BUCKETS_URL}/${bucket}`,
        body,
      );
      expect(response.status).toBe(404);
      expectRefusal(response.body, "bucket_not_found", { bucket });
    }
  });

  it("refuses an unknown collection, an unknown item, and a removed item, and writes nothing", async () => {
    const { server, db } = await midEpisode();
    await db
      .updateTable("media_items")
      .set({ removed_at: FIXTURE_TIME })
      .where("id", "=", "ads-1")
      .execute();
    const before = await readRevisions(db);
    const put = (member: unknown) =>
      putBucket(server, COMMERCIALS_URL, [itemMember("ads-2"), member]);

    const collection = await put(collectionMember("gone"));
    expect(collection.status).toBe(400);
    expectRefusal(collection.body, "media_collection_not_found", {
      mediaCollectionId: "gone",
    });
    for (const id of ["gone", "ads-1"]) {
      const item = await put(itemMember(id));
      expect(item.status).toBe(400);
      expectRefusal(item.body, "media_item_not_found", { mediaItemIds: [id] });
    }

    await expect(readRevisions(db)).resolves.toEqual(before);
    await expect(
      db.selectFrom("channel_bucket_members").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it("refuses a write built on a list the bucket no longer holds, and changes nothing", async () => {
    const { server, db } = await midEpisode();
    await putBucket(server, COMMERCIALS_URL, [
      itemMember("ads-1"),
      itemMember("ads-2"),
    ]);
    const fingerprint = await readBucketFingerprint(server, COMMERCIALS_URL);
    // Another browser takes one out and puts the collection in.
    const saved = [itemMember("ads-1"), collectionMember()];
    await putBucket(server, COMMERCIALS_URL, saved);
    const before = await readRevisions(db);
    const sequence = await entrySequence(db, CHANNEL_ID);

    // An unknown item in the same write is not what the owner hears about.
    for (const member of [itemMember("ads-2"), itemMember("gone")]) {
      const { status, body } = await send(server, "PUT", COMMERCIALS_URL, {
        fingerprint,
        members: [member],
      });
      expect(status).toBe(409);
      expectRefusal(body, "bucket_out_of_date", {
        channelId: CHANNEL_ID,
        bucket: "commercial",
      });
    }

    await expect(send(server, "GET", BUCKETS_URL)).resolves.toMatchObject({
      body: [{ members: saved }, {}, {}, {}, {}, {}],
    });
    await expect(readRevisions(db)).resolves.toEqual(before);
    await expect(entrySequence(db, CHANNEL_ID)).resolves.toEqual(sequence);
  });

  it("refuses a write that does not say which list it was built from", async () => {
    const { server } = await midEpisode();

    await expect(
      send(server, "PUT", COMMERCIALS_URL, { members: [collectionMember()] }),
    ).resolves.toMatchObject({
      status: 400,
      body: {
        error: { code: "invalid_request", fields: [{ path: "fingerprint" }] },
      },
    });
  });

  it.each([
    [
      "a source twice, whatever its hours",
      [collectionMember(), { ...collectionMember(), hours: LATE_NIGHT }],
      "members",
    ],
    [
      "a generated source",
      [{ source: { kind: "generated" }, hours: null }],
      "members[0].source.kind",
    ],
    [
      "only one of the hours",
      [{ ...collectionMember(), hours: { startMinute: 60 } }],
      "members[0].hours.endMinute",
    ],
    [
      "hours past the end of the day",
      [
        {
          ...collectionMember(),
          hours: { startMinute: 60, endMinute: 24 * 60 },
        },
      ],
      "members[0].hours",
    ],
    [
      "hours that start and end together",
      [{ ...collectionMember(), hours: { startMinute: 60, endMinute: 60 } }],
      "members[0].hours.endMinute",
    ],
  ])("refuses %s", async (_, members, path) => {
    const { server } = await midEpisode();

    await expect(
      putBucket(server, COMMERCIALS_URL, members),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request", fields: [{ path }] } },
    });
  });
});

describe("bucket writes and the schedule", () => {
  it("regenerates from the boundary and never touches the airing entry", async () => {
    const { server, db } = await midEpisode();
    const entries = await readScheduleEntries(db, CHANNEL_ID);
    const shape = await readScheduleShape(db, CHANNEL_ID);
    const before = await readRevisions(db);

    await putBucket(server, COMMERCIALS_URL, [collectionMember()]);

    const after = await readScheduleEntries(db, CHANNEL_ID);
    expect(after[0]).toEqual(entries[0]);
    // Every later entry is numbered on from the last.
    expect(after[1].sequence_number).toBeGreaterThan(
      entries.at(-1)!.sequence_number,
    );
    await expect(readRevisions(db)).resolves.toEqual({
      schedule: before.schedule + 1,
      configuration: before.configuration + 1,
    });
    // Nothing airs a clip yet, so the same programs stand at the same times.
    const programs = (entry: (typeof shape.entries)[number]) => [
      entry.media_item_id,
      entry.starts_at,
      entry.ends_at,
    ];
    const regenerated = await readScheduleShape(db, CHANNEL_ID);
    expect(
      regenerated.entries.slice(0, shape.entries.length).map(programs),
    ).toEqual(shape.entries.map(programs));
  });

  it("logs a regeneration as a bucket's change", async () => {
    const { lines, stream } = captureLogLines();
    const { server } = await startScheduleScenarioServer(
      {},
      { logger: { level: "info", stream } },
    );

    await putBucket(server, COMMERCIALS_URL, [itemMember("item-001")]);

    expect(
      lines.filter((line) => line.reason === "bucket_changed"),
    ).toMatchObject([{ channelId: CHANNEL_ID }]);
  });

  it("regenerates after the airing entry when the last member leaves, and not when nothing changes", async () => {
    const { server, db } = await midEpisode();
    const put = (members: unknown[]) =>
      putBucket(server, COMMERCIALS_URL, members);
    await put([collectionMember()]);
    const filled = await readRevisions(db);
    const sequence = await entrySequence(db, CHANNEL_ID);

    await expect(put([collectionMember()])).resolves.toMatchObject({
      status: 200,
      body: { members: [collectionMember()] },
    });
    await expect(readRevisions(db)).resolves.toEqual(filled);
    await expect(entrySequence(db, CHANNEL_ID)).resolves.toEqual(sequence);

    await put([]);
    await expect(readRevisions(db)).resolves.toEqual({
      schedule: filled.schedule + 1,
      configuration: filled.configuration + 1,
    });
    const [airing, ...later] = await entryIds(db, CHANNEL_ID);
    expect(airing).toBe(ids[0]);
    expect(later.length).toBeGreaterThan(0);
    expect(later.filter((id) => ids.includes(id))).toEqual([]);
  });

  it("holds one collection in the same bucket on two channels, regenerating only the one written", async () => {
    const { server, db } = await midEpisode();
    await db
      .insertInto("channels")
      .values({ ...channelFixture, id: "second", number: "70" })
      .execute();
    await insertCollectionAssignment(db, {
      id: "second-assignment",
      channelId: "second",
      mediaCollectionId: collectionFixture.id,
    });
    await send(server, "POST", "/channels/second/schedule/generate");
    const members = [collectionMember()];
    await putBucket(server, COMMERCIALS_URL, members);
    const first = await entrySequence(db, CHANNEL_ID);
    const second = await entrySequence(db, "second");
    expect(second.length).toBeGreaterThan(1);

    await expect(
      putBucket(server, "/channels/second/buckets/commercial", members),
    ).resolves.toMatchObject({ status: 200 });

    await expect(entrySequence(db, CHANNEL_ID)).resolves.toEqual(first);
    await expect(entrySequence(db, "second")).resolves.not.toEqual(second);
    await expect(send(server, "GET", BUCKETS_URL)).resolves.toMatchObject({
      body: [{ members }, {}, {}, {}, {}, {}],
    });
  });

  it("generates the schedule a channel had before the migration while its buckets are empty", async () => {
    const generate = async (
      prepare?: (db: Kysely<unknown>) => Promise<void>,
    ) => {
      const { server, db } = await startTestServer({
        seed: async (db) => {
          await seedScheduleScenario(db, {
            items: [22, 23, 24].map((minutes) => ({
              durationMs: minutes * 60_000,
            })),
            source: "random",
          });
          await prepare?.(db as Kysely<unknown>);
        },
        overrides: (db) => ({
          schedules: new ScheduleService(db, { now: () => FIXTURE_TIME }),
        }),
      });
      await server.ready();
      return readScheduleShape(db, CHANNEL_ID);
    };

    const migrated = await generate();
    // Without the table, as a database before the migration is.
    const before = await generate(async (db) =>
      channelBucketsMigration.down?.(db),
    );

    expect(migrated.entries.length).toBeGreaterThan(3);
    expect(migrated).toEqual(before);
  });
});
