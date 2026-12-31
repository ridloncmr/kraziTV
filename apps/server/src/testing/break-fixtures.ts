// Gives a channel real breaks to plan in tests only; production code must never import this module.
import type { Kysely } from "kysely";

import { BreakSettingsRepository } from "../break-settings/break-settings-repository.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { collectionMember, replaceBucket } from "./bucket-fixtures.js";
import { FIXTURE_TIME } from "./catalog-fixtures.js";
import { channelFixture } from "./channel-fixtures.js";
import { insertCollectionOfItems } from "./schedule-fixtures.js";

const MINUTE = 60_000;

/**
 * Stores moments a check found black and silent for long enough to be trusted
 * in every show, at whole minutes into each file.
 */
export async function insertFoundBreaks(
  db: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
  minutes: readonly number[],
): Promise<void> {
  await db
    .insertInto("media_break_candidates")
    .values(
      mediaItemIds.flatMap((media_item_id) =>
        minutes.map((minute, position) => ({
          media_item_id,
          position,
          instant_ms: minute * MINUTE,
          black_ms: 1_000,
          silence_ms: 1_000,
        })),
      ),
    )
    .execute();
}

/**
 * Gives the fixture channel breaks: 40 ads of 30 seconds and 5 promos of 15 in
 * its buckets, as the collections `ads` and `promos` of files `ads-1` and so on,
 * **Every show**, and a break point at 7 and 15 minutes into each program.
 * Insert the channel and its programs first.
 */
export async function seedBreaks(
  db: Kysely<DatabaseSchema>,
  programIds: readonly string[],
): Promise<void> {
  const channelId = channelFixture.id;
  await insertCollectionOfItems(db, "ads", Array(40).fill(30_000));
  await insertCollectionOfItems(db, "promos", Array(5).fill(15_000));
  await replaceBucket(db, channelId, "commercial", [collectionMember("ads")]);
  await replaceBucket(db, channelId, "promo", [collectionMember("promos")]);
  await new BreakSettingsRepository(db).change(
    db,
    channelId,
    { clockAlignment: "every_show" },
    FIXTURE_TIME,
  );
  await insertFoundBreaks(db, programIds, [7, 15]);
}
