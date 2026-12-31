// CLOCK-015: a run with breaks lets streams in, and reads break points in few reads.
import {
  DEFAULT_BREAK_SETTINGS,
  generateProgramming,
} from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { readItemBreaksWithin } from "../../../break-scan/persistence/read-item-breaks.js";
import type { DatabaseSchema } from "../../../database/schema/database-schema.js";
import {
  insertFoundBreaks,
  seedBreaks,
} from "../../../testing/break-fixtures.js";
import { FIXTURE_TIME } from "../../../testing/catalog-fixtures.js";
import { channelFixture } from "../../../testing/channel-fixtures.js";
import { movieFacts } from "../../../testing/collection-fixtures.js";
import { seedScheduleScenario } from "../../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../../testing/test-environment.js";
import { loadProgrammingInputs } from "../programming-inputs.js";
import { generateInTurns } from "./generate-in-turns.js";
import { readProgramBreakPoints } from "./program-break-points.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CHANNEL = channelFixture.id;

/** Reads what a channel's first schedule generates from, over a day. */
async function readOptions(db: Kysely<DatabaseSchema>) {
  const { collections: _, ...inputs } = await loadProgrammingInputs(
    db,
    CHANNEL,
    FIXTURE_TIME,
  );
  let blocks = 0;
  return {
    channelSeed: 1,
    programmingSeed: 2,
    rebuildCount: 0,
    ...inputs,
    timeZone: "UTC",
    startsAt: FIXTURE_TIME,
    through: FIXTURE_TIME + 24 * HOUR,
    nextSequenceNumber: 0,
    maxEntries: 500,
    createBlockId: () => `block-${(blocks += 1)}`,
  };
}

/** A channel of the given shows in order, with breaks 7 and 15 minutes in. */
async function setup(minutes: number[]) {
  const { db } = await openTestDatabase();
  const { itemIds } = await seedScheduleScenario(db, {
    items: minutes.map((length) => ({ durationMs: length * MINUTE })),
    source: "chronological",
  });
  await seedBreaks(db, itemIds);
  return { db, itemIds };
}

describe("generating in turns", () => {
  it("gives what one uninterrupted run with every break point gives", async () => {
    const { db, itemIds } = await setup(Array<number>(40).fill(22));
    const reads: string[][] = [];
    const read = (ids: readonly string[]) => {
      reads.push([...ids]);
      return readProgramBreakPoints(db, ids);
    };

    const inTurns = await generateInTurns(await readOptions(db), read);

    const options = await readOptions(db);
    const whole = generateProgramming({
      ...options,
      breaks: options.breaks && {
        ...options.breaks,
        breakPoints: await readProgramBreakPoints(db, itemIds),
      },
    });
    expect(inTurns).toEqual(whole);
    if (whole.kind !== "generated") throw new Error(whole.reason);
    expect(whole.entries.length).toBeGreaterThan(40);
    expect(whole.entries[0]?.breaks).toHaveLength(3);
    // One read for all of them, however many programs there are.
    expect(reads).toHaveLength(1);
    expect(reads[0]).toHaveLength(40);
  });

  it("reads the break points of a long run in parts, each program's once", async () => {
    const { db, itemIds } = await setup(Array<number>(120).fill(12));
    const reads: number[] = [];
    const asked = new Set<string>();

    const twoDays = {
      ...(await readOptions(db)),
      through: FIXTURE_TIME + 48 * HOUR,
    };
    const generated = await generateInTurns(twoDays, (ids) => {
      reads.push(ids.length);
      for (const id of ids) asked.add(id);
      return readProgramBreakPoints(db, ids);
    });

    if (generated.kind !== "generated") throw new Error(generated.reason);
    expect(reads).toEqual([100, 20]);
    expect(asked).toEqual(new Set(itemIds));
    // The point at 15 minutes is past the end of a found one's show.
    const offsets = generated.entries.flatMap(({ breaks = [] }) =>
      breaks.flatMap(({ offsetMs }) => offsetMs ?? []),
    );
    expect(offsets.length).toBeGreaterThan(50);
    expect(new Set(offsets)).toEqual(new Set([7 * MINUTE]));
  });
});

describe("what a channel's breaks are planned from", () => {
  it("is nothing on a channel with empty buckets", async () => {
    const { db } = await openTestDatabase();
    await seedScheduleScenario(db, {
      items: [{ durationMs: 22 * MINUTE }],
      source: "chronological",
    });

    expect((await readOptions(db)).breaks).toBeUndefined();
  });

  it("names each bucket and counts long files nothing matched as movies", async () => {
    const { db, itemIds } = await setup([22, 69, 70, 90, 40]);
    const [, , , episode, movie] = itemIds;
    await db
      .insertInto("content_facts")
      .values([
        { ...movieFacts(episode ?? "", null, null), content_type: "episode" },
        movieFacts(movie ?? "", null, null),
      ])
      .execute();

    const { breaks } = await readOptions(db);

    expect(breaks?.settings).toMatchObject({
      ...DEFAULT_BREAK_SETTINGS,
      clockAlignment: "every_show",
    });
    expect(breaks?.buckets.commercials).toHaveLength(40);
    expect(breaks?.buckets.promos).toHaveLength(5);
    expect(breaks?.buckets.filler).toEqual([]);
    expect([...(breaks?.movieIds ?? [])].sort()).toEqual([itemIds[2], movie]);
  });

  it("leaves out a moment not good enough to trust", async () => {
    const { db } = await openTestDatabase();
    const { itemIds } = await seedScheduleScenario(db, {
      items: [{ durationMs: 22 * MINUTE }],
      source: "chronological",
    });
    // Silence alone counts for nothing, and black alone is only a possible break.
    await insertFoundBreaks(db, itemIds, [7, 11, 15]);
    for (const [position, found] of [
      [1, { black_ms: 0 }],
      [2, { silence_ms: null }],
    ] as const) {
      await db
        .updateTable("media_break_candidates")
        .set(found)
        .where("position", "=", position)
        .execute();
    }
    const stored = await readItemBreaksWithin(db, itemIds);
    expect(
      stored.get(itemIds[0] ?? "")?.breakPoints.map(({ trust }) => trust),
    ).toEqual(["trusted", "possible"]);

    await expect(readProgramBreakPoints(db, itemIds)).resolves.toEqual(
      new Map([
        [itemIds[0], [{ offsetMs: 7 * MINUTE, evidence: "black_or_silence" }]],
      ]),
    );
  });
});
