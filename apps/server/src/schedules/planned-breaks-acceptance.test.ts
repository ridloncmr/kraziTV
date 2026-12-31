// CLOCK-015: a channel airs breaks once its buckets give it something to air.
import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { iso, send } from "../testing/api-requests.js";
import { collectionSource } from "../testing/assignment-bodies.js";
import { insertFoundBreaks, seedBreaks } from "../testing/break-fixtures.js";
import {
  collectionMember,
  itemMember,
  replaceBucket,
} from "../testing/bucket-fixtures.js";
import { putBucket } from "../testing/bucket-requests.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  minutesAfterFixtureTime,
  titledItemFixture,
} from "../testing/catalog-fixtures.js";
import {
  assignmentFixture,
  channelFixture,
} from "../testing/channel-fixtures.js";
import { manualClock } from "../testing/manual-clock.js";
import { sequentialIds } from "../testing/record-sources.js";
import { recordingLog } from "../testing/recording-log.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
  insertMixedAssignment,
  readScheduleEntries,
  seedScheduleScenario,
} from "../testing/schedule-fixtures.js";
import { createBarrier } from "../testing/test-barrier.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  startTestServer,
} from "../testing/test-environment.js";
import {
  readGuideProgrammes,
  xmltvTimestamp,
} from "../testing/xmltv-programmes.js";
import { readEntryBreaks } from "./persistence/breaks/entry-breaks.js";
import { SchedulePreview } from "./preview/schedule-preview.js";
import { ScheduleService } from "./schedule-service.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const SECOND = 1_000;
const CHANNEL_ID = channelFixture.id;
const CHANNEL_URL = `/channels/${CHANNEL_ID}`;
const BUCKETS_URL = `${CHANNEL_URL}/buckets`;
const T0 = FIXTURE_TIME;
const at = minutesAfterFixtureTime;

/**
 * Boots a server with a channel of 22-minute shows, on **Every show** with ads,
 * promos, and breaks at 7 and 15 minutes unless `seed` says otherwise, and its
 * first schedule generated at T0.
 */
async function boot({
  seed = (db, itemIds) => seedBreaks(db, itemIds),
  lengthsMs = Array(3).fill(22 * MINUTE),
  dataDirectory,
  isSeeded = false,
  completeReadMs,
  timeZone = "UTC",
  clock = manualClock(T0),
}: {
  seed?: (db: Kysely<DatabaseSchema>, itemIds: string[]) => Promise<void>;
  lengthsMs?: number[];
  dataDirectory?: string;
  isSeeded?: boolean;
  completeReadMs?: number;
  timeZone?: string;
  clock?: ReturnType<typeof manualClock>;
} = {}) {
  const { server, db, dependencies } = await startTestServer({
    dataDirectory,
    seed: async (db) => {
      if (isSeeded) return;
      const { itemIds } = await seedScheduleScenario(db, {
        items: lengthsMs.map((durationMs) => ({ durationMs })),
        source: "chronological",
      });
      await seed(db, itemIds);
    },
    overrides: (db) => ({
      schedules: new ScheduleService(db, {
        now: clock.now,
        createId: sequentialIds(`${timeZone}-entry`),
        programmingTimezone: timeZone,
        completeReadMs,
      }),
      schedulePreview: new SchedulePreview(db, clock.now, timeZone),
    }),
  });
  await server.ready();
  const { schedules, schedulePreview } = dependencies;
  return { server, db, clock, schedules, schedulePreview };
}

/** Reads the channel's entries in order, each with its breaks. */
async function readAirings(db: Kysely<DatabaseSchema>) {
  const entries = await readScheduleEntries(db, CHANNEL_ID);
  const breaks = await readEntryBreaks(
    db,
    entries.map(({ id }) => id),
  );
  return entries.map((entry) => ({
    entry,
    breaks: breaks.get(entry.id) ?? [],
  }));
}

/** The kinds of clip in each break of an entry, each break's kinds once. */
const kindsOf = ({ breaks }: Awaited<ReturnType<typeof readAirings>>[number]) =>
  breaks.map(({ offsetMs, clips }) => [
    offsetMs,
    ...new Set(clips.map(({ kind }) => kind)),
  ]);

/** The offsets of the breaks inside each show. */
const insideOf = (airings: Awaited<ReturnType<typeof readAirings>>) =>
  airings.map(({ breaks }) =>
    breaks.flatMap(({ offsetMs }) => (offsetMs === null ? [] : [offsetMs])),
  );

describe("a channel with something in its buckets", () => {
  it("airs two breaks inside each episode and one after, and lines up with the clock", async () => {
    const { db } = await boot();

    const airings = await readAirings(db);

    for (const airing of airings.slice(0, 20)) {
      expect(kindsOf(airing)).toEqual([
        [7 * MINUTE, "commercial", "promo"],
        [15 * MINUTE, "commercial", "promo"],
        [null, "commercial", "promo"],
      ]);
      // On time is within half a minute of the half hour.
      const late = (airing.entry.ends_at + 30 * SECOND) % (30 * MINUTE);
      expect(late).toBeLessThanOrEqual(60 * SECOND);
    }
  });

  it("airs one promo between shows and lines up with nothing when it has only promos", async () => {
    const { db } = await boot({
      seed: async (db, itemIds) => {
        await seedBreaks(db, itemIds);
        await replaceBucket(db, CHANNEL_ID, "commercial", []);
      },
    });

    for (const { entry, breaks } of await readAirings(db)) {
      expect(breaks).toEqual([
        {
          offsetMs: null,
          clips: [
            {
              kind: "promo",
              durationMs: 15 * SECOND,
              mediaItemId: expect.stringMatching(/^promos-/),
            },
          ],
        },
      ]);
      expect(entry.ends_at - entry.starts_at).toBe(22 * MINUTE + 15 * SECOND);
    }
  });

  it("schedules exactly as before with nothing in any, whatever its settings", async () => {
    const airs = async (
      seed: (db: Kysely<DatabaseSchema>) => Promise<void>,
    ) => {
      const { db } = await boot({ seed });
      return (await readAirings(db)).map(({ entry, breaks }) => {
        expect(breaks).toEqual([]);
        expect(entry.last_break_media_item_ids).toBeNull();
        const { starts_at, ends_at, media_item_id, sequence_number } = entry;
        return { starts_at, ends_at, media_item_id, sequence_number };
      });
    };

    const before = await airs(async () => {});
    const emptied = await airs(async (db) => {
      await seedBreaks(db, ["item-001", "item-002", "item-003"]);
      await replaceBucket(db, CHANNEL_ID, "commercial", []);
      await replaceBucket(db, CHANNEL_ID, "promo", []);
    });

    // Back to back, for three days.
    expect(before).toEqual(
      Array.from({ length: Math.ceil((72 * 60) / 22) }, (_, index) => ({
        starts_at: at(22 * index),
        ends_at: at(22 * (index + 1)),
        media_item_id: `item-00${(index % 3) + 1}`,
        sequence_number: index,
      })),
    );
    expect(emptied).toEqual(before);
  });
});

describe("the owner's break points", () => {
  it("hold breaks 3 s in from an end they are nearer to, and stay stored where they were put", async () => {
    const { server, db, clock, schedules } = await boot();
    const editUrl = "/media-items/item-002/breaks/edits";
    clock.set(at(1));

    for (const edit of [
      { kind: "remove", instantMs: 7 * MINUTE },
      { kind: "remove", instantMs: 15 * MINUTE },
      { kind: "add", instantMs: 22 * MINUTE - 2 * SECOND },
    ]) {
      expect((await send(server, "POST", editUrl, edit)).status).toBeLessThan(
        300,
      );
    }
    await schedules.regenerate(CHANNEL_ID, recordingLog());

    const inside = insideOf(await readAirings(db));
    expect(inside.slice(0, 3)).toEqual([
      [7 * MINUTE, 15 * MINUTE],
      [22 * MINUTE - 3 * SECOND],
      [7 * MINUTE, 15 * MINUTE],
    ]);
    const { body } = await send(server, "GET", "/media-items/item-002/breaks");
    expect(
      (body as { breakPoints: { instantMs: number }[] }).breakPoints.map(
        ({ instantMs }) => instantMs,
      ),
    ).toEqual([22 * MINUTE - 2 * SECOND]);
  });

  it("past the end of a shorter replacement hold one break 3 s before it", async () => {
    const { db, clock, schedules } = await boot({
      seed: async (db, itemIds) => {
        await seedBreaks(db, itemIds);
        await db
          .deleteFrom("media_break_candidates")
          .where("media_item_id", "=", "item-002")
          .execute();
        await db
          .insertInto("media_break_edits")
          .values(
            [20, 21].map((minutes) => ({
              media_item_id: "item-002",
              instant_ms: minutes * MINUTE,
              action: "added" as const,
            })),
          )
          .execute();
      },
    });
    clock.set(at(1));
    await db
      .updateTable("media_items")
      .set({ duration_ms: 18 * MINUTE })
      .where("id", "=", "item-002")
      .execute();

    await schedules.regenerate(CHANNEL_ID, recordingLog());

    expect(insideOf(await readAirings(db))[1]).toEqual([
      18 * MINUTE - 3 * SECOND,
    ]);
  });
});

describe("what changes a schedule's breaks", () => {
  it("is not a finished break scan, whose points the next extension uses", async () => {
    const { db, clock, schedules } = await boot({
      seed: async (db, itemIds) => {
        await seedBreaks(db, itemIds);
        await db.deleteFrom("media_break_candidates").execute();
      },
    });
    const before = await readAirings(db);
    expect(insideOf(before).flat()).toEqual([]);

    await insertFoundBreaks(db, ["item-001", "item-002", "item-003"], [7, 15]);
    clock.set(at(10 * 60));
    await schedules.ensureCoverage(CHANNEL_ID, recordingLog());

    const after = await readAirings(db);
    expect(after.slice(0, before.length)).toEqual(before);
    const added = insideOf(after.slice(before.length));
    expect(added.length).toBeGreaterThan(10);
    expect(new Set(added.map(String))).toEqual(
      new Set([String([7 * MINUTE, 15 * MINUTE])]),
    );
  });

  it("is a bucket edit, from the entry after the one airing", async () => {
    const { server, db, clock } = await boot();
    const before = await readAirings(db);
    await db
      .insertInto("media_items")
      .values(titledItemFixture("new-ad", { duration_ms: 45 * SECOND }))
      .execute();
    // In its first break.
    clock.set(at(8));

    const added = await putBucket(server, `${BUCKETS_URL}/commercial`, [
      itemMember("new-ad"),
    ]);
    expect(added.status).toBe(200);

    const edited = await readAirings(db);
    expect(edited[0]).toEqual(before[0]);
    const ads = edited
      .slice(1)
      .flatMap(({ breaks }) => breaks.flatMap(({ clips }) => clips))
      .filter(({ kind }) => kind === "commercial");
    expect(new Set(ads.map(({ mediaItemId }) => mediaItemId))).toEqual(
      new Set(["new-ad"]),
    );

    const emptied = await putBucket(server, `${BUCKETS_URL}/commercial`, []);
    expect(emptied.status).toBe(200);

    const [airing, ...later] = await readAirings(db);
    expect(airing).toEqual(before[0]);
    expect(new Set(later.map((entry) => String(kindsOf(entry))))).toEqual(
      new Set([",promo"]),
    );
  });

  it("is a break setting, from the entry after the one airing", async () => {
    const { server, db, clock } = await boot();
    const before = await readAirings(db);
    clock.set(at(8));

    const saved = await send(server, "PATCH", `${CHANNEL_URL}/break-settings`, {
      commercialsAir: "between_shows_only",
    });
    expect(saved.status).toBe(200);

    const [airing, ...later] = await readAirings(db);
    expect(airing).toEqual(before[0]);
    expect(insideOf(later).flat()).toEqual([]);
    expect(later[0]?.breaks[0]?.clips.length).toBeGreaterThan(1);
  });
});

describe("the guide of a channel with breaks", () => {
  it("lists each show from its start to the next one's, and no clip", async () => {
    const { server, db } = await boot();
    const window = { start: T0, end: at(8 * 60) };

    const guide = await send(
      server,
      "GET",
      `${CHANNEL_URL}/schedule?start=${iso(window.start)}&end=${iso(window.end)}`,
    );
    const xml = await server.inject({ method: "GET", url: "/plex/xmltv.xml" });

    const { entries } = guide.body as {
      entries: { mediaItemId: string; startsAt: string; endsAt: string }[];
    };
    const programmes = readGuideProgrammes(xml.body);
    expect(entries.length).toBeGreaterThan(14);
    expect(programmes.length).toBeGreaterThan(entries.length);
    for (const [index, { mediaItemId, endsAt }] of entries.entries()) {
      expect(mediaItemId).toMatch(/^item-/);
      expect(endsAt).toBe(entries[index + 1]?.startsAt ?? endsAt);
    }
    const stored = await readScheduleEntries(db, CHANNEL_ID);
    expect(programmes.map(({ start, stop }) => [start, stop])).toEqual(
      stored
        .slice(0, programmes.length)
        .map(({ starts_at, ends_at }) => [
          xmltvTimestamp(starts_at),
          xmltvTimestamp(ends_at),
        ]),
    );
  });
});

describe("a preview of a channel with breaks", () => {
  it("shows the breaks a regeneration then generates, mid-schedule", async () => {
    const { db, clock, schedules, schedulePreview } = await boot();
    clock.set(at(5 * 60 + 8));
    const before = await readAirings(db);
    const { length: aired } = before.filter(
      ({ entry }) => entry.starts_at <= clock.now(),
    );

    const preview = await schedulePreview.previewProgramming(
      CHANNEL_ID,
      recordingLog(),
    );

    await expect(readAirings(db)).resolves.toEqual(before);
    await schedules.regenerate(CHANNEL_ID, recordingLog());
    if (preview.kind !== "preview") throw new Error(preview.kind);
    const generated = (await readAirings(db)).slice(aired);
    expect(
      preview.entries.map(({ mediaItemId, startsAt, breaks }) => ({
        mediaItemId,
        startsAt,
        breaks: breaks ?? [],
      })),
    ).toEqual(
      generated.map(({ entry, breaks }) => ({
        mediaItemId: entry.media_item_id,
        startsAt: entry.starts_at,
        breaks,
      })),
    );
  });
});

describe("restarting under another programming timezone", () => {
  /** Boots in UTC, then again eight minutes later in New York. */
  async function restart(
    seed: (db: Kysely<DatabaseSchema>, itemIds: string[]) => Promise<void>,
  ) {
    const dataDirectory = await createTemporaryDirectory();
    const clock = manualClock(T0);
    const first = await boot({ dataDirectory, clock, seed });
    const before = await readAirings(first.db);
    clock.set(at(8));
    const { db } = await boot({
      dataDirectory,
      clock,
      isSeeded: true,
      timeZone: "America/New_York",
    });
    return { before, after: await readAirings(db) };
  }

  /** The UTC hours the breaks that air one clip start in. */
  const hoursOf = (
    airings: Awaited<ReturnType<typeof readAirings>>,
    mediaItemId: string,
  ) =>
    new Set(
      airings.flatMap(({ entry, breaks }) => {
        let startsAt = entry.starts_at;
        return breaks.flatMap(({ offsetMs, clips }) => {
          const breakAt = startsAt + (offsetMs ?? entry.duration_ms);
          for (const { durationMs } of clips) startsAt += durationMs;
          return clips.some((clip) => clip.mediaItemId === mediaItemId)
            ? [new Date(breakAt).getUTCHours()]
            : [];
        });
      }),
    );

  it("moves a clip's hours on a channel with no rule, after the airing entry", async () => {
    const { before, after } = await restart(async (db, itemIds) => {
      await seedBreaks(db, itemIds);
      await db
        .insertInto("media_items")
        .values(titledItemFixture("noon-ad", { duration_ms: 20 * SECOND }))
        .execute();
      await replaceBucket(db, CHANNEL_ID, "commercial", [
        collectionMember("ads"),
        itemMember("noon-ad", { startMinute: 12 * 60, endMinute: 13 * 60 }),
      ]);
    });

    expect(after[0]).toEqual(before[0]);
    expect(hoursOf(before, "noon-ad")).toEqual(new Set([12]));
    expect(hoursOf(after, "noon-ad")).toEqual(new Set([17]));
    // The turn it was in goes on: clips never chose a program.
    expect(after.map(({ entry }) => entry.media_item_id).slice(0, 9)).toEqual(
      before.map(({ entry }) => entry.media_item_id).slice(0, 9),
    );
  });

  it("leaves a channel with neither a rule nor anything in a bucket untouched", async () => {
    const { before, after } = await restart(async () => {});

    expect(after.slice(0, before.length)).toEqual(before);
  });
});

describe("beside a change", () => {
  const HOURS_AHEAD = 40;

  /** What Up Next and a Special's preview say of the channel's schedule. */
  async function readAhead(
    server: FastifyInstance,
    now: number,
    hoursAhead = HOURS_AHEAD,
  ) {
    const [upNext, special] = await Promise.all([
      send(
        server,
        "GET",
        `${CHANNEL_URL}/programming-assignments/${assignmentFixture.id}/preview?mediaCollectionId=${collectionFixture.id}`,
      ),
      send(server, "POST", `${CHANNEL_URL}/reservations/preview`, {
        startsAt: iso(now + hoursAhead * 60 * MINUTE),
        source: { kind: "media_items", mediaItemIds: ["special"] },
      }),
    ]);
    const { upcoming } = upNext.body as { upcoming: unknown[] };
    const { beyondHorizon, resumesWith } = special.body as {
      beyondHorizon: boolean;
      resumesWith: unknown;
    };
    return { upcoming, beyondHorizon, resumesWith };
  }

  /** Boots with eight shows, so one's next ten selections reach past the first part. */
  async function bootEightShows(channelCount = 1) {
    const context = await boot({
      seed: async (db, itemIds) => {
        await seedBreaks(db, itemIds);
        await db
          .insertInto("media_items")
          .values(titledItemFixture("special", { duration_ms: 90 * MINUTE }))
          .execute();
        for (const index of [1, 2, 3, 4, 5, 6, 7]) {
          const id = `other-${index}`;
          await insertCollectionOfItems(
            db,
            id,
            Array<number>(3).fill(22 * MINUTE),
          );
          await insertMixedAssignment(db, id, [collectionSource(id)], index);
        }
        for (let index = 1; index < channelCount; index += 1) {
          const id = `ahead-${index}`;
          await db
            .insertInto("channels")
            .values({ ...channelFixture, id, number: `9${index}`, name: id })
            .execute();
          await insertCollectionAssignment(db, { id, channelId: id });
          await replaceBucket(db, id, "commercial", [collectionMember("ads")]);
        }
      },
    });
    context.clock.set(at(8));
    return context;
  }

  /** Boots with so few entries that a change leaves one small chunk for later. */
  async function bootLongShows(completeReadMs?: number) {
    const context = await boot({
      completeReadMs,
      lengthsMs: Array(3).fill(50 * MINUTE),
      seed: async (db, itemIds) => {
        await seedBreaks(db, itemIds);
        await db
          .insertInto("media_items")
          .values(titledItemFixture("special", { duration_ms: 90 * MINUTE }))
          .execute();
      },
    });
    context.clock.set(at(8));
    return context;
  }

  it.each([
    { left: "much", bootShows: bootEightShows, hoursAhead: HOURS_AHEAD },
    // Complete before the preview, which generates outside its snapshot, ends.
    { left: "little", bootShows: bootLongShows, hoursAhead: 71 },
  ])(
    "still being saved with $left left to plan, Up Next and a Special's preview read the whole schedule",
    async ({ bootShows, hoursAhead }) => {
      const { server, clock, schedules } = await bootShows();
      const barrier = createBarrier();
      const saving = schedules.applyInputChange(
        recordingLog(),
        "bucket_changed",
        async () => {
          await barrier.wait();
          return { value: undefined, affectedChannelIds: [CHANNEL_ID] };
        },
      );
      await barrier.reached;

      const reading = readAhead(server, clock.now(), hoursAhead);
      // Long enough for both to be waiting for the database the change holds.
      for (let turn = 0; turn < 20; turn += 1) await yieldToEventLoop();
      barrier.release();
      const beside = await reading;

      await saving;
      await schedules.coverageCompleted();
      expect(beside).toEqual(await readAhead(server, clock.now(), hoursAhead));
      expect(beside.upcoming).toHaveLength(10);
      expect(beside.beyondHorizon).toBe(false);
    },
  );

  it("answers with what there is when changes never stop", async () => {
    const { schedules } = await bootLongShows(300);
    let reads = 0;

    // Every read finds the channel changed again, so none is ever good enough.
    const answer = await schedules.readComplete(
      CHANNEL_ID,
      recordingLog(),
      async () => {
        await schedules.applyInputChange(
          recordingLog(),
          "bucket_changed",
          async () => ({ value: undefined, affectedChannelIds: [CHANNEL_ID] }),
        );
        return (reads += 1);
      },
    );

    expect(answer).toBe(reads);
    await schedules.coverageCompleted();
  });

  it("reads again when coverage was short and complete again before the read ended", async () => {
    const { db, schedules } = await bootLongShows();
    const readThrough = async () =>
      (
        await db
          .selectFrom("channel_schedule_states")
          .select("last_generated_through")
          .executeTakeFirstOrThrow()
      ).last_generated_through;
    const seen: number[] = [];

    const through = await schedules.readComplete(
      CHANNEL_ID,
      recordingLog(),
      async () => {
        if (seen.length > 0) return readThrough();
        const saving = schedules.applyInputChange(
          recordingLog(),
          "bucket_changed",
          async () => ({ value: undefined, affectedChannelIds: [CHANNEL_ID] }),
        );
        await saving;
        // The first chunk's end, before the next transaction can begin.
        seen.push(await readThrough());
        await schedules.coverageCompleted();
        return seen[0];
      },
    );

    expect(seen[0]).toBeLessThan(at(8 + 72 * 60));
    expect(through).toBeGreaterThanOrEqual(at(8 + 72 * 60));
    expect(through).toBe(await readThrough());
  });

  it.each([
    ["to one channel", 1],
    ["to several", 3],
  ])(
    "just answered, %s, Up Next and a Special's preview read the whole schedule",
    async (_, channelCount) => {
      const { server, db, clock, schedules } =
        await bootEightShows(channelCount);
      const others = Array.from(
        { length: channelCount - 1 },
        (_, index) => `ahead-${index + 1}`,
      );
      const coverageOf = async (channelId: string) =>
        (
          await db
            .selectFrom("channel_schedule_states")
            .select("last_generated_through")
            .where("channel_id", "=", channelId)
            .executeTakeFirstOrThrow()
        ).last_generated_through;

      // The channel read is the last to be completed.
      await schedules.applyInputChange(
        recordingLog(),
        "bucket_changed",
        async () => ({
          value: undefined,
          affectedChannelIds: [...others, CHANNEL_ID],
        }),
      );
      expect(await coverageOf(CHANNEL_ID)).toBeLessThan(
        clock.now() + HOURS_AHEAD * 60 * MINUTE,
      );
      const straightAfter = await readAhead(server, clock.now());

      await schedules.coverageCompleted();
      expect(straightAfter).toEqual(await readAhead(server, clock.now()));
      expect(straightAfter.upcoming).toHaveLength(10);
      expect(straightAfter.beyondHorizon).toBe(false);
      expect(straightAfter.resumesWith).not.toBeNull();
    },
  );
});
