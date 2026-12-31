// INFO-005: a channel with something in its Infomercials bucket airs it every
// night in place of its shows.
import type { FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { send } from "../testing/api-requests.js";
import { collectionAssignment } from "../testing/assignment-bodies.js";
import { seedBreaks } from "../testing/break-fixtures.js";
import { collectionMember, itemMember } from "../testing/bucket-fixtures.js";
import { putBucket } from "../testing/bucket-requests.js";
import {
  FIXTURE_TIME,
  minutesAfterFixtureTime,
} from "../testing/catalog-fixtures.js";
import {
  assignmentFixture,
  channelFixture,
} from "../testing/channel-fixtures.js";
import { recordingLog } from "../testing/recording-log.js";
import { reserveItems } from "../testing/reservation-fixtures.js";
import {
  insertCollectionOfItems,
  readBlocks,
  readScheduleEntries,
  readScheduleShape,
} from "../testing/schedule-fixtures.js";
import {
  startScheduleScenarioServer,
  startScheduleServer,
} from "../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";
import { readEntryBreaks } from "./persistence/breaks/entry-breaks.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const SECOND = 1_000;
const DAY = 24 * 60;
const CHANNEL_ID = channelFixture.id;
const CHANNEL_URL = `/channels/${CHANNEL_ID}`;
const BUCKET_URL = `${CHANNEL_URL}/buckets/infomercial`;
const SETTINGS_URL = `${CHANNEL_URL}/break-settings`;
const at = minutesAfterFixtureTime;

/** Puts the collection `info` in the channel's bucket, or empties it. */
async function fillBucket(server: FastifyInstance, isFilled = true) {
  const { status } = await putBucket(
    server,
    BUCKET_URL,
    isFilled ? [collectionMember("info")] : [],
  );
  expect(status).toBe(200);
}

/**
 * Boots a server at midnight UTC with a channel of episodes of 22, 23, and 24
 * minutes and, in its bucket, infomercials `info-1` and so on. Without breaks
 * its shows end at 2:18, so its first night is known to the minute.
 */
async function boot({
  infomercials = [28, 28, 28],
  episodes = [22, 23, 24],
  hasBreaks = false,
  entriesPerTransaction,
}: {
  infomercials?: number[];
  episodes?: number[];
  hasBreaks?: boolean;
  entriesPerTransaction?: number;
} = {}) {
  const context = await startScheduleScenarioServer(
    { items: episodes.map((minutes) => ({ durationMs: minutes * MINUTE })) },
    { entriesPerTransaction },
  );
  const { server, db, dependencies } = context;
  await insertCollectionOfItems(
    db,
    "info",
    infomercials.map((minutes) => minutes * MINUTE),
  );
  if (hasBreaks) {
    await seedBreaks(
      db,
      episodes.map((_, index) => `item-00${index + 1}`),
    );
  }
  await fillBucket(server);
  await dependencies.schedules.coverageCompleted();
  return { ...context, schedules: dependencies.schedules };
}

type Entry = Awaited<ReturnType<typeof readScheduleEntries>>[number];

const isInfomercial = ({ media_item_id }: Pick<Entry, "media_item_id">) =>
  media_item_id.startsWith("info-");

/** What airs, as `<media>@<minutes after midnight on the first day>`. */
const airs = (entries: readonly Entry[]) =>
  entries.map(
    ({ media_item_id, starts_at }) =>
      `${media_item_id}@${(starts_at - FIXTURE_TIME) / MINUTE}`,
  );

/** The entries starting on a night, from one hour before **From** to one after **To**. */
const nightOf = (entries: readonly Entry[], day = 0) =>
  entries.filter(
    ({ starts_at }) =>
      starts_at >= at(day * DAY + 60) && starts_at < at(day * DAY + 360),
  );

const read = (db: Kysely<DatabaseSchema>) =>
  readScheduleEntries(db, CHANNEL_ID);

describe("a channel with something in its Infomercials bucket", () => {
  it("airs it from the end of the show airing at From until the next would end past To", async () => {
    const { db } = await boot();

    const entries = await read(db);
    const night = nightOf(entries);

    const infomercials = night.filter(isInfomercial);
    expect(infomercials.map(({ starts_at }) => starts_at)).toEqual(
      [138, 166, 194, 222, 250].map(at),
    );
    // 278 to 306 would be past To, so shows are back early.
    expect(night[night.indexOf(infomercials[4]) + 1]).toMatchObject({
      starts_at: at(278),
      media_item_id: expect.stringMatching(/^item-/),
    });
    // Each airs once before any airs again, across nights, and never by day.
    const all = entries.filter(isInfomercial).map((e) => e.media_item_id);
    expect(all.length).toBeGreaterThanOrEqual(15);
    for (let index = 0; index + 3 <= all.length; index += 3) {
      expect(new Set(all.slice(index, index + 3)).size).toBe(3);
    }
    for (const { starts_at } of entries.filter(isInfomercial)) {
      const minute = ((starts_at - FIXTURE_TIME) / MINUTE) % DAY;
      expect(minute).toBeGreaterThanOrEqual(120);
      expect(minute).toBeLessThan(300);
    }
  });

  it("airs each only in the hours its member allows", async () => {
    const { server, db, schedules } = await boot();
    const hours = (from: number, to: number) => ({
      startMinute: from * 60,
      endMinute: to * 60,
    });

    const { status } = await putBucket(server, BUCKET_URL, [
      itemMember("info-1", hours(10, 12)),
      itemMember("info-2", hours(2, 3)),
      itemMember("info-3"),
    ]);
    expect(status).toBe(200);
    await schedules.coverageCompleted();

    const infomercials = (await read(db)).filter(isInfomercial);
    const aired = new Set(infomercials.map((entry) => entry.media_item_id));
    expect(aired).toEqual(new Set(["info-2", "info-3"]));
    for (const { media_item_id, starts_at } of infomercials) {
      if (media_item_id !== "info-2") continue;
      expect(((starts_at - FIXTURE_TIME) / MINUTE) % DAY).toBeLessThan(180);
    }
    // The other goes on past 3 AM, so the window itself did not end then.
    expect(
      infomercials.some(
        ({ starts_at }) => ((starts_at - FIXTURE_TIME) / MINUTE) % DAY >= 180,
      ),
    ).toBe(true);
  });

  it("resumes its shows at the episode they would have played", async () => {
    const { db } = await boot();

    const shows = (await read(db)).filter((entry) => !isInfomercial(entry));

    expect(shows.map(({ media_item_id }) => media_item_id)).toEqual(
      shows.map((_, index) => `item-00${(index % 3) + 1}`),
    );
  });

  it("stores each night as one marked block that names nothing", async () => {
    const { db } = await boot();

    const entries = await read(db);
    const blocks = await readBlocks(db);
    const marked = blocks.filter((block) => block.infomercial_window === 1);

    expect(marked).toHaveLength(3);
    expect(marked[0]).toMatchObject({
      starts_at: at(138),
      assignment_id: null,
      reservation_id: null,
      source_kind: "media_item",
      media_item_id: null,
    });
    const markedIds = new Set(marked.map(({ id }) => id));
    for (const entry of entries) {
      expect(markedIds.has(entry.programming_block_id ?? "")).toBe(
        isInfomercial(entry),
      );
    }
  });

  it("catches up once and then stays on the half hour, with breaks on", async () => {
    // Long enough to be off the half hour when one ends in the window.
    const { db } = await boot({
      infomercials: [28, 28],
      episodes: [97, 98, 99],
      hasBreaks: true,
    });

    const entries = await read(db);
    const breaks = await readEntryBreaks(
      db,
      entries.map(({ id }) => id),
    );
    const afterOf = (entry: Entry) =>
      (breaks.get(entry.id) ?? [])
        .filter(({ offsetMs }) => offsetMs === null)
        .flatMap(({ clips }) => clips)
        .reduce((sum, { durationMs }) => sum + durationMs, 0);
    const lateness = (instant: number) =>
      Math.abs(((instant + 15 * MINUTE) % (30 * MINUTE)) - 15 * MINUTE);

    for (const day of [0, 1, 2]) {
      const night = nightOf(entries, day);
      const first = night.findIndex(isInfomercial);
      expect(first).toBeGreaterThan(0);
      const airingAtFrom = night[first - 1];
      expect(airingAtFrom?.starts_at).toBeLessThanOrEqual(at(day * DAY + 120));
      const shown = night.slice(first).filter(isInfomercial);
      for (const { starts_at, ends_at } of shown) {
        expect(lateness(starts_at)).toBeLessThanOrEqual(30 * SECOND);
        expect(ends_at).toBeLessThanOrEqual(at(day * DAY + 300) + 30 * SECOND);
      }
      const resumed = night[first + shown.length];
      expect(resumed?.starts_at).toBeLessThanOrEqual(at(day * DAY + 301));
      // Back only once no further one would fit.
      expect(resumed?.starts_at).toBeGreaterThan(at(day * DAY + 300 - 28));
      // An ordinary break here lasts a few minutes.
      if (day === 0) expect(afterOf(airingAtFrom)).toBeGreaterThan(10 * MINUTE);
    }
  });

  it("schedules as if empty when nothing in it fits the window", async () => {
    const { server, db, schedules } = await boot({
      infomercials: [181, 0.01],
    });
    const unusable = await readScheduleShape(db, CHANNEL_ID);
    expect((await read(db)).some(isInfomercial)).toBe(false);

    await fillBucket(server, false);
    await schedules.coverageCompleted();

    const { blocks, entries } = await readScheduleShape(db, CHANNEL_ID);
    expect(airsShape(entries)).toEqual(airsShape(unusable.entries));
    expect(blocks).toEqual(unusable.blocks);
  });

  it("lets a Special inside the window air at its time, and goes on after it", async () => {
    const { server, db, schedules } = await boot();
    await insertCollectionOfItems(db, "special", [30 * MINUTE]);

    await reserveItems(server, at(180), ["special-1"]);
    await schedules.coverageCompleted();

    const night = nightOf(await read(db));
    const special = night.findIndex((e) => e.media_item_id === "special-1");
    expect(night[special]).toMatchObject({
      starts_at: at(180),
      ends_at: at(210),
    });
    expect(isInfomercial(night[special + 1])).toBe(true);
    expect(night[special + 1].starts_at).toBe(at(210));
    // The one at 166 would cross the Special.
    expect(
      airs(night.filter(isInfomercial)).map((a) => a.split("@")[1]),
    ).toEqual(["138", "210", "238", "266"]);
  });

  it("airs over a rule, whose show goes on the next night where it left off", async () => {
    const { server, db, schedules } = await boot();
    await insertCollectionOfItems(db, "horror", Array(30).fill(50 * MINUTE));
    const assignment = await send(
      server,
      "POST",
      `${CHANNEL_URL}/programming-assignments`,
      { ...collectionAssignment("horror"), participation: "rule_only" },
    );
    expect(assignment.status).toBe(201);
    const rule = await send(
      server,
      "POST",
      `${CHANNEL_URL}/programming-rules`,
      {
        name: "Horror",
        behavior: "feature",
        priority: 5,
        window: { startMinute: 0, endMinute: 240 },
        sources: [{ assignmentId: assignment.body.id as string }],
      },
    );
    expect(rule.status).toBe(201);
    await schedules.coverageCompleted();

    const entries = await read(db);
    const horror = entries.filter((e) => e.media_item_id.startsWith("horror"));

    // The second airs over 2:00, so the third waits for the next night.
    expect(airs(horror.slice(0, 2))).toEqual(["horror-1@22", "horror-2@72"]);
    expect(horror[2].starts_at).toBeGreaterThanOrEqual(at(DAY));
    expect(horror.map(({ media_item_id }) => media_item_id)).toEqual(
      horror.map((_, index) => `horror-${index + 1}`),
    );
    for (const { starts_at } of horror) {
      expect(((starts_at - FIXTURE_TIME) / MINUTE) % DAY).toBeLessThan(120);
    }
    expect(horror.at(-1)?.starts_at).toBeGreaterThan(at(2 * DAY));
  });
});

/** What a schedule airs and when, without the numbers a regeneration moves. */
const airsShape = (
  entries: Awaited<ReturnType<typeof readScheduleShape>>["entries"],
) =>
  entries.map(({ media_item_id, starts_at, ends_at, block }) => ({
    media_item_id,
    starts_at,
    ends_at,
    block,
  }));

describe("a change while an infomercial airs", () => {
  /** Boots, and moves on to ten minutes into the first night's second one. */
  async function duringSecond() {
    const context = await boot();
    context.clock.set(at(176));
    const before = await read(context.db);
    const airing = before.findIndex((e) => e.starts_at === at(166));
    expect(isInfomercial(before[airing])).toBe(true);
    return { ...context, before, airing };
  }

  it("to an empty bucket leaves it airing and takes out every later one", async () => {
    const { server, db, schedules, before, airing } = await duringSecond();

    await fillBucket(server, false);
    await schedules.coverageCompleted();

    const after = await read(db);
    expect(after.slice(0, airing + 1)).toEqual(before.slice(0, airing + 1));
    expect(after.slice(airing + 1).some(isInfomercial)).toBe(false);
    expect(after[airing + 1].starts_at).toBe(at(194));
    // The episode after the last one that aired.
    expect(after[airing + 1].media_item_id).toBe(
      before.slice(airing).find((e) => !isInfomercial(e))?.media_item_id,
    );
  });

  it("that empties and fills it again goes on where the shuffle was", async () => {
    const { server, db, schedules, before } = await duringSecond();

    await fillBucket(server, false);
    await schedules.coverageCompleted();
    await fillBucket(server);
    await schedules.coverageCompleted();

    expect(airs(await read(db)).slice(0, before.length)).toEqual(airs(before));
  });

  it("to the window moves later nights and leaves it airing", async () => {
    const { server, db, schedules, before, airing } = await duringSecond();

    const saved = await send(server, "PATCH", SETTINGS_URL, {
      infomercialStartMinute: 60,
      infomercialEndMinute: 180,
    });
    expect(saved.status).toBe(200);
    await schedules.coverageCompleted();

    const after = await read(db);
    expect(after.slice(0, airing + 1)).toEqual(before.slice(0, airing + 1));
    const later = after.slice(airing + 1).filter(isInfomercial);
    expect(later.length).toBeGreaterThan(5);
    for (const { starts_at, ends_at } of later) {
      expect(((starts_at - FIXTURE_TIME) / MINUTE) % DAY).toBeGreaterThan(59);
      expect(((ends_at - FIXTURE_TIME) / MINUTE) % DAY).toBeLessThanOrEqual(
        180,
      );
    }
  });

  it("gives the same infomercials however often it regenerates", async () => {
    const { db, schedules, before } = await duringSecond();

    for (const _ of ["once", "twice"]) {
      await schedules.regenerate(CHANNEL_ID, recordingLog());

      // Coverage reaches a little further, since the clock has moved.
      expect(airs(await read(db)).slice(0, before.length)).toEqual(
        airs(before),
      );
    }
  });

  it("previews exactly what a regeneration then airs", async () => {
    const { server, db, schedules } = await duringSecond();
    const { body } = await send(
      server,
      "GET",
      `${CHANNEL_URL}/programming-preview?turns=50`,
    );
    const { turns } = body as {
      turns: {
        assignmentId: string | null;
        member: unknown;
        isInfomercialWindow: boolean;
        continues: boolean;
        programs: { mediaItemId: string; startsAt: string }[];
      }[];
    };

    await schedules.regenerate(CHANNEL_ID, recordingLog());

    const listed = turns.flatMap(({ programs }) =>
      programs.map(
        ({ mediaItemId, startsAt }) =>
          `${mediaItemId}@${(Date.parse(startsAt) - FIXTURE_TIME) / MINUTE}`,
      ),
    );
    const generated = (await read(db)).filter((e) => e.starts_at > at(176));
    expect(listed.length).toBeGreaterThan(80);
    expect(listed).toEqual(airs(generated).slice(0, listed.length));
    // The night's own block goes on, and is told apart from a turn.
    expect(turns[0]).toMatchObject({
      isInfomercialWindow: true,
      continues: true,
      assignmentId: null,
      member: null,
    });
    for (const turn of turns) {
      expect(turn.isInfomercialWindow).toBe(
        turn.programs[0]?.mediaItemId.startsWith("info-"),
      );
      expect(turn.assignmentId).toBe(
        turn.isInfomercialWindow ? null : assignmentFixture.id,
      );
    }
  });
});

describe("the infomercials' shuffle", () => {
  it("goes on the next night after a regeneration by day", async () => {
    const { db, clock, schedules } = await boot({
      infomercials: [28, 28, 28, 28, 28, 28, 28],
    });
    const before = airs(await read(db));
    // The last entry kept is an ordinary show.
    clock.set(at(12 * 60));

    await schedules.regenerate(CHANNEL_ID, recordingLog());

    expect(airs(await read(db)).slice(0, before.length)).toEqual(before);
  });

  it("goes on after the last infomercial to air has left the database", async () => {
    const { db, clock, schedules } = await boot({
      infomercials: [28, 28, 28, 28, 28, 28, 28],
    });
    const before = await read(db);
    clock.set(at(12 * 60));
    // As a purge does with an ended entry whose file was removed.
    const last = before
      .filter((e) => isInfomercial(e) && e.starts_at < at(DAY))
      .at(-1);
    await db
      .deleteFrom("schedule_entries")
      .where("id", "=", last?.id ?? "")
      .execute();

    await schedules.regenerate(CHANNEL_ID, recordingLog());

    expect(airs(await read(db)).slice(0, before.length - 1)).toEqual(
      airs(before.filter((entry) => entry !== last)),
    );
  });

  it.each([false, true])(
    "and every night are the same in chunks of one entry, with breaks %s",
    async (hasBreaks) => {
      const options = { infomercials: [28, 41, 17, 28], hasBreaks };
      const whole = await boot(options);
      const chunked = await boot({ ...options, entriesPerTransaction: 1 });

      const [one, many] = await Promise.all(
        [whole, chunked].map(async ({ db }) => ({
          ...(await readScheduleShape(db, CHANNEL_ID)),
          progress: await db
            .selectFrom("channel_clip_progress")
            .selectAll()
            .orderBy("sequence_number")
            .orderBy("cycle_key")
            .execute(),
        })),
      );
      expect(one.entries.filter(isInfomercial).length).toBeGreaterThan(12);
      expect(many).toEqual(one);
    },
  );
});

describe("restarting under another programming timezone", () => {
  /**
   * Boots in UTC, then again under `timeZone` at `minute`. Returns what aired
   * by then, and the local minute of each infomercial that starts later.
   */
  async function restart(
    timeZone: string,
    minute: number,
    infomercials?: number[],
  ) {
    const { db, clock, dataDirectory } = await boot({ infomercials });
    clock.set(at(minute));
    const before = await read(db);

    const later = await startScheduleServer(dataDirectory, clock, timeZone, {
      programmingTimezone: timeZone,
    });
    await later.dependencies.schedules.coverageCompleted();
    const after = await read(later.db);
    const airing = after.findIndex(
      (e) => e.starts_at <= at(minute) && e.ends_at > at(minute),
    );
    return { db: later.db, before, after, airing };
  }

  it.each([
    // Open in both, so the night goes on, but closes an hour sooner.
    { timeZone: "Europe/Paris", minute: 176, offset: 60 },
    // Open before, and only an hour from now after, so a second night starts.
    { timeZone: "Atlantic/Azores", minute: 140, offset: -60 },
    // Open before and closed after.
    { timeZone: "America/New_York", minute: 176, offset: -300 },
    // Closed before and open after.
    { timeZone: "America/Los_Angeles", minute: 610, offset: -480 },
  ])(
    "moves the window to $timeZone's night at minute $minute, on a channel with no rule",
    async ({ timeZone, minute, offset }) => {
      const { before, after, airing } = await restart(timeZone, minute);

      expect(after.slice(0, airing + 1)).toEqual(before.slice(0, airing + 1));
      const later = after.slice(airing + 1);
      const local = (instant: number) =>
        ((instant - FIXTURE_TIME) / MINUTE + offset + DAY) % DAY;
      const infomercials = later.filter(isInfomercial);
      expect(infomercials.length).toBeGreaterThan(10);
      for (const { starts_at, ends_at } of infomercials) {
        expect(local(starts_at)).toBeGreaterThanOrEqual(120);
        expect(local(ends_at)).toBeLessThanOrEqual(300);
      }
      // No show starts where the window has one that fits.
      for (const { starts_at } of later.filter((e) => !isInfomercial(e))) {
        const minuteOfDay = local(starts_at);
        expect(minuteOfDay >= 120 && minuteOfDay <= 272).toBe(false);
      }
      // Neither the shuffle nor the shows start over.
      const all = after.filter(isInfomercial).map((e) => e.media_item_id);
      for (let index = 0; index + 3 <= all.length; index += 3) {
        expect(new Set(all.slice(index, index + 3)).size).toBe(3);
      }
      const shows = after.filter((entry) => !isInfomercial(entry));
      expect(shows.map(({ media_item_id }) => media_item_id)).toEqual(
        shows.map((_, index) => `item-00${(index % 3) + 1}`),
      );
    },
  );

  it("moves the nights planned before, though their files are missing at that restart", async () => {
    const zone = "America/New_York";
    const { db, clock, dataDirectory } = await boot();
    clock.set(at(600));
    const setStatus = (status: "missing" | "available") =>
      db
        .updateTable("media_items")
        .set({ status })
        .where("id", "like", "info-%")
        .execute();
    const startLater = async (name: string) => {
      const { db, dependencies } = await startScheduleServer(
        dataDirectory,
        clock,
        name,
        { programmingTimezone: zone },
      );
      await dependencies.schedules.coverageCompleted();
      return (await read(db)).filter(
        (entry) => isInfomercial(entry) && entry.starts_at > at(600),
      );
    };

    await setStatus("missing");
    await expect(startLater("missing")).resolves.toEqual([]);

    // Found again by the next restart, whose extension plans a night with them.
    await setStatus("available");
    clock.set(at(600 + DAY));
    const planned = await startLater("found");
    expect(planned.length).toBeGreaterThan(0);
    for (const { starts_at } of planned) {
      const local = ((starts_at - FIXTURE_TIME) / MINUTE - 300 + DAY) % DAY;
      expect(local).toBeGreaterThanOrEqual(120);
      expect(local).toBeLessThan(300);
    }
  });

  it.each([
    ["a bucket holding an empty collection", []],
    ["a bucket too long for any window", [200, 200, 200]],
  ])("leaves a channel with no rule and %s untouched", async (_, lengths) => {
    const { db, before, after } = await restart("Europe/Paris", 176, lengths);

    expect(after.slice(0, before.length)).toEqual(before);
    await expect(
      db
        .selectFrom("server_settings")
        .select("programming_timezone")
        .executeTakeFirst(),
    ).resolves.toEqual({ programming_timezone: "Europe/Paris" });
  });
});
