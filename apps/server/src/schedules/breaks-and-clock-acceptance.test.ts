// CLOCK-019: the breaks and branding spec's promises, read from what a channel
// with full buckets really transmits.
import type { PlayoutItem } from "@krazitv/krazi-brain";
import { afterEach, describe, expect, it } from "vitest";

import type { Bucket } from "../channel-buckets/contracts.js";
import { iso, send } from "../testing/api-requests.js";
import { seedBreaks } from "../testing/break-fixtures.js";
import { collectionMember, replaceBucket } from "../testing/bucket-fixtures.js";
import { putBucket } from "../testing/bucket-requests.js";
import { titledItemFixture } from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { recordingLog } from "../testing/recording-log.js";
import { reserveItems } from "../testing/reservation-fixtures.js";
import {
  insertCollectionOfItems,
  readScheduleEntries,
} from "../testing/schedule-fixtures.js";
import { startScheduleScenarioServer } from "../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";
import { readEntryBreaks } from "./persistence/breaks/entry-breaks.js";

afterEach(cleanUpTestEnvironment);

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const CHANNEL_ID = channelFixture.id;
const CHANNEL_URL = `/channels/${CHANNEL_ID}`;
const EIGHT_PM = Date.UTC(2027, 0, 5, 20);
/** How far a break of 30-second ads may miss its target: within one clip. */
const ROUNDING_MS = 30 * SECOND;

type Broadcast = Exclude<PlayoutItem, { type: "off_air" }>;

/**
 * Boots a channel of files this many minutes long with what `seedBreaks` gives
 * it, and moves the clock past its first schedule to `startsAt`, where a new
 * one then begins. `settings` go through the route; the clock is on **Every
 * show** unless they say otherwise.
 */
async function airFrom(
  startsAt: number,
  {
    minutes = [22, 22, 22],
    settings,
    timeZone = "UTC",
    seed,
  }: {
    minutes?: number[];
    settings?: Record<string, unknown>;
    timeZone?: string;
    seed?: (
      db: Awaited<ReturnType<typeof startScheduleScenarioServer>>["db"],
    ) => Promise<void>;
  } = {},
) {
  const context = await startScheduleScenarioServer(
    { items: minutes.map((length) => ({ durationMs: length * MINUTE })) },
    { programmingTimezone: timeZone },
  );
  const { server, db, clock, dependencies } = context;
  const { schedules, playout } = dependencies;
  await seedBreaks(
    db,
    minutes.map((_, index) => `item-00${index + 1}`),
  );
  await seed?.(db);
  const { status } = await send(
    server,
    "PATCH",
    `${CHANNEL_URL}/break-settings`,
    { clockAlignment: "every_show", ...settings },
  );
  expect(status).toBe(200);
  await schedules.coverageCompleted();
  clock.set(startsAt);
  await schedules.ensureCoverage(CHANNEL_ID, recordingLog());

  /** Lists what the channel transmits in a window, off-air time left out. */
  const listItems = async (start: number, end: number) => {
    const timeline = await playout.getTimeline(
      CHANNEL_ID,
      start,
      end,
      recordingLog(),
    );
    if (timeline.kind !== "timeline") throw new Error(timeline.kind);
    return timeline.items.flatMap((item) =>
      item.type === "off_air" ? [] : [item],
    );
  };
  /** Lists the entries from `startsAt` on. */
  const listEntries = async () =>
    (await readScheduleEntries(db, CHANNEL_ID)).filter(
      (entry) => entry.starts_at >= startsAt,
    );
  return { ...context, schedules, listItems, listEntries };
}

/** Groups clips that air back to back into the breaks a viewer sees. */
function breaksOf(items: readonly Broadcast[]) {
  const breaks: { startsAt: number; mediaItemIds: (string | null)[] }[] = [];
  for (const [index, item] of items.entries()) {
    if (item.type !== "clip") continue;
    if (items[index - 1]?.type !== "clip") {
      breaks.push({ startsAt: item.startsAt, mediaItemIds: [] });
    }
    breaks.at(-1)?.mediaItemIds.push(item.mediaItemId);
  }
  return breaks;
}

describe("lining up with the clock", () => {
  it("ends five 22-minute episodes from 8:00 at 10:00 on every couple of hours", async () => {
    const { listEntries } = await airFrom(EIGHT_PM, {
      settings: { clockAlignment: "every_couple_of_hours" },
    });

    const entries = await listEntries();

    expect(entries[0]?.starts_at).toBe(EIGHT_PM);
    const endsAt = entries[4]?.ends_at ?? 0;
    expect(Math.abs(endsAt - (EIGHT_PM + 2 * HOUR))).toBeLessThanOrEqual(
      ROUNDING_MS,
    );
  });

  it("is back on the half hour within two episodes of starting 10 minutes late on every show", async () => {
    const { listEntries } = await airFrom(EIGHT_PM + 10 * MINUTE);

    const entries = await listEntries();

    expect(entries[0]?.starts_at).toBe(EIGHT_PM + 10 * MINUTE);
    const endsAt = entries[1]?.ends_at ?? 0;
    expect(Math.abs(endsAt - (EIGHT_PM + HOUR))).toBeLessThanOrEqual(
      ROUNDING_MS,
    );
  });

  it.each([
    { adsInMovies: "light", endsAfter: 90 },
    // Off the clock, for the programs after it to absorb.
    { adsInMovies: "normal", endsAfter: 85 + (85 * 10) / 60 },
  ])(
    "gives an 85-minute movie on $adsInMovies its own ads, far from two hours",
    async ({ adsInMovies, endsAfter }) => {
      const { listEntries } = await airFrom(EIGHT_PM, {
        minutes: [85, 85, 85],
        settings: { clockAlignment: "every_couple_of_hours", adsInMovies },
      });

      const movies = await listEntries();

      const lengthMs = (movies[0]?.ends_at ?? 0) - EIGHT_PM;
      expect(Math.abs(lengthMs - endsAfter * MINUTE)).toBeLessThanOrEqual(
        ROUNDING_MS,
      );
      for (const { starts_at, ends_at } of movies) {
        expect(ends_at - starts_at).toBeLessThan(105 * MINUTE);
      }
    },
  );

  it.each(["every_couple_of_hours", "every_show", "never"])(
    "cuts no show or clip short on %s, and breaks only at trusted points",
    async (clockAlignment) => {
      const { db, listItems, listEntries } = await airFrom(EIGHT_PM, {
        minutes: [22, 43, 24],
        settings: { clockAlignment },
        seed: async (db) => {
          await insertCollectionOfItems(db, "cartoons", [200_000, 260_000]);
          await replaceBucket(db, CHANNEL_ID, "filler", [
            collectionMember("cartoons"),
          ]);
          // Black alone is not good enough to trust, and the third show has
          // nothing better.
          await db
            .updateTable("media_break_candidates")
            .set({ silence_ms: null })
            .where((eb) =>
              eb.or([
                eb("media_item_id", "=", "item-003"),
                eb.and([
                  eb("media_item_id", "=", "item-002"),
                  eb("position", "=", 0),
                ]),
              ]),
            )
            .execute();
        },
      });
      const trusted: Record<string, number[]> = {
        "item-001": [7, 15],
        "item-002": [15],
        "item-003": [],
      };
      const entries = (await listEntries()).slice(0, 60);
      const items = await listItems(EIGHT_PM, entries.at(-1)?.ends_at ?? 0);
      const files = new Map(
        (
          await db
            .selectFrom("media_items")
            .select(["id", "duration_ms"])
            .execute()
        ).map(({ id, duration_ms }) => [id, duration_ms]),
      );
      const breaks = await readEntryBreaks(
        db,
        entries.map(({ id }) => id),
      );

      const inside = new Set<string>();
      for (const { id, media_item_id } of entries) {
        const offsets = (breaks.get(id) ?? []).map(({ offsetMs }) => offsetMs);
        // One after the show at most, so one at most between two shows.
        expect(new Set(offsets).size).toBe(offsets.length);
        for (const offsetMs of offsets) {
          if (offsetMs === null) continue;
          expect(trusted[media_item_id]).toContain(offsetMs / MINUTE);
          inside.add(`${media_item_id}@${offsetMs / MINUTE}`);
        }
        const segments = items.filter(
          (item) => item.scheduleEntryId === id && item.type === "program",
        );
        // Each picks up where the last stopped, and the last ends the file.
        let playedMs = 0;
        for (const { startsAt, endsAt, startOffsetMs } of segments) {
          expect(startOffsetMs).toBe(playedMs);
          playedMs += endsAt - startsAt;
        }
        expect(playedMs).toBe(files.get(media_item_id));
      }
      expect(inside.size).toBeGreaterThan(1);
      const clips = items.filter((item) => item.type === "clip");
      expect(clips.length).toBeGreaterThan(entries.length);
      for (const { mediaItemId, startsAt, endsAt } of clips) {
        expect(endsAt - startsAt).toBe(files.get(mediaItemId ?? ""));
      }
      for (const [index, { startsAt }] of items.entries()) {
        expect(startsAt).toBe(items[index - 1]?.endsAt ?? EIGHT_PM);
      }
    },
  );
});

describe("a Special after a show that just fits", () => {
  it.each([
    { spareMinutes: 0, adMinutes: 0 },
    { spareMinutes: 2, adMinutes: 2 },
  ])(
    "airs the show with $adMinutes minutes of breaks when $spareMinutes are left",
    async ({ spareMinutes, adMinutes }) => {
      const { server, db, schedules, listEntries } = await airFrom(EIGHT_PM);
      await db
        .insertInto("media_items")
        .values(titledItemFixture("special", { duration_ms: 50 * MINUTE }))
        .execute();
      const [airing, second] = await listEntries();
      // Alone, the second show takes 8 minutes of ads.
      const plannedMs = (second?.ends_at ?? 0) - (second?.starts_at ?? 0);
      expect(plannedMs).toBeGreaterThan(28 * MINUTE);
      const specialAt = (airing?.ends_at ?? 0) + (22 + spareMinutes) * MINUTE;

      await reserveItems(server, specialAt, ["special"]);
      await schedules.coverageCompleted();

      const [, show, special] = await listEntries();
      expect(show?.media_item_id).toBe(second?.media_item_id);
      expect(special).toMatchObject({
        media_item_id: "special",
        starts_at: specialAt,
      });
      const adsMs = (show?.ends_at ?? 0) - (show?.starts_at ?? 0) - 22 * MINUTE;
      expect(adsMs).toBeLessThanOrEqual(adMinutes * MINUTE);
      expect(adsMs).toBeGreaterThanOrEqual(adMinutes * MINUTE - ROUNDING_MS);
    },
  );
});

// Spec 0003's hours criterion. The instants are written out in UTC, so the test
// does not work out the local clock the way kraziBrain does.
describe("ads kept to 10 PM to 4 AM on a day the clocks change", () => {
  it.each([
    {
      change: "forward",
      opens: "2027-03-14T03:00Z",
      closes: "2027-03-14T08:00Z",
      elevenPm: "2027-03-14T04:00Z",
      threeAm: "2027-03-14T07:00Z",
      noon: "2027-03-14T16:00Z",
    },
    {
      change: "back",
      opens: "2027-11-07T02:00Z",
      closes: "2027-11-07T09:00Z",
      elevenPm: "2027-11-07T03:00Z",
      threeAm: "2027-11-07T08:00Z",
      noon: "2027-11-07T17:00Z",
    },
  ])(
    "air all night and at no other time when they go $change, while other ads air all day",
    async ({ opens, closes, elevenPm, threeAm, noon }) => {
      const from = Date.parse(opens) - 12 * HOUR;
      const until = Date.parse(closes) + 12 * HOUR;
      const { listItems } = await airFrom(from, {
        timeZone: "America/New_York",
        seed: async (db) => {
          await insertCollectionOfItems(
            db,
            "night",
            Array<number>(20).fill(30 * SECOND),
          );
          await replaceBucket(db, CHANNEL_ID, "commercial", [
            collectionMember("ads"),
            collectionMember("night", {
              startMinute: 22 * 60,
              endMinute: 4 * 60,
            }),
          ]);
        },
      });

      const breaks = breaksOf(await listItems(from, until));
      /** The breaks that start in the hour after an instant and air one of `kind`. */
      const inHourOf = (instant: number, kind: string) =>
        breaks.filter(
          ({ startsAt, mediaItemIds }) =>
            startsAt >= instant &&
            startsAt < instant + HOUR &&
            mediaItemIds.some((id) => id?.startsWith(`${kind}-`)),
        ).length;

      for (let hour = from; hour < until; hour += HOUR) {
        const isNight = hour >= Date.parse(opens) && hour < Date.parse(closes);
        const at = iso(hour);
        expect(inHourOf(hour, "night") > 0, `night ads at ${at}`).toBe(isNight);
        expect(inHourOf(hour, "ads"), `other ads at ${at}`).toBeGreaterThan(0);
      }
      expect(inHourOf(Date.parse(elevenPm), "night")).toBeGreaterThan(0);
      expect(inHourOf(Date.parse(threeAm), "night")).toBeGreaterThan(0);
      expect(inHourOf(Date.parse(noon), "night")).toBe(0);
    },
  );
});

// Spec 0003's criterion for the five buckets that air in breaks. Infomercials
// air in a window of their own (spec 0005).
describe("removing the last member of a bucket", () => {
  it.each<Bucket>(["commercial", "filler", "promo", "bumper", "station_id"])(
    "stops every %s after the airing show, whose breaks stay as they were",
    async (bucket) => {
      const { server, clock, schedules, listItems } = await airFrom(EIGHT_PM, {
        settings: { longestBreakMinutes: 1 },
        seed: async (db) => {
          for (const [kind, id, seconds] of [
            ["filler", "cartoons", 65],
            ["bumper", "bumpers", 5],
            ["station_id", "ids", 10],
          ] as const) {
            await insertCollectionOfItems(
              db,
              id,
              Array<number>(6).fill(seconds * SECOND),
            );
            await replaceBucket(db, CHANNEL_ID, kind, [collectionMember(id)]);
          }
        },
      });
      const until = EIGHT_PM + 24 * HOUR;
      const before = await listItems(EIGHT_PM, until);
      const kindsIn = (items: readonly Broadcast[]) =>
        new Set(
          items.flatMap((item) => (item.type === "clip" ? item.clipKind : [])),
        );
      const isAiring = ({ scheduleEntryId }: Broadcast) =>
        scheduleEntryId === before[0]?.scheduleEntryId;
      const withoutRevision = ({ scheduleRevision: _, ...item }: Broadcast) =>
        item;
      expect(kindsIn(before).size).toBe(5);
      // In a clip of the show's first break.
      const clip = before.find(({ type }) => type === "clip");
      clock.set((clip?.startsAt ?? 0) + SECOND);

      const { status } = await putBucket(
        server,
        `${CHANNEL_URL}/buckets/${bucket}`,
        [],
      );
      expect(status).toBe(200);
      await schedules.coverageCompleted();
      const after = await listItems(EIGHT_PM, until);
      // The schedule grows a day later, from what the bucket holds then.
      clock.set(until);
      await schedules.ensureCoverage(CHANNEL_ID, recordingLog());
      const grown = await listItems(until + 60 * HOUR, until + 71 * HOUR);

      expect(after.filter(isAiring).map(withoutRevision)).toEqual(
        before.filter(isAiring).map(withoutRevision),
      );
      // Only commercials air in breaks inside a show, and beside filler a bumper
      // airs nowhere else.
      const stopped = bucket === "commercial" ? [bucket, "bumper"] : [bucket];
      const others = [...kindsIn(before)].filter(
        (kind) => !stopped.includes(kind),
      );
      for (const later of [after.filter((item) => !isAiring(item)), grown]) {
        expect(kindsIn(later)).toEqual(new Set(others));
      }
    },
  );
});
