// Bucket fixtures for tests only; production code must never import this module.
import type { Kysely } from "kysely";

import type { Bucket, BucketMember } from "../channel-buckets/contracts.js";
import { BucketRepository } from "../channel-buckets/persistence/bucket-repository.js";
import {
  bucketFingerprint,
  selectMembers,
  toMember,
} from "../channel-buckets/persistence/bucket-rows.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { collectionSource, itemSource } from "./assignment-bodies.js";
import { FIXTURE_TIME } from "./catalog-fixtures.js";

/** A bucket member of one file, which airs at any time unless given hours. */
export function itemMember(
  mediaItemId: string,
  hours: BucketMember["hours"] = null,
): BucketMember {
  return { source: itemSource(mediaItemId), hours };
}

/** A bucket member of one collection, which airs at any time unless given hours. */
export function collectionMember(
  mediaCollectionId: string,
  hours: BucketMember["hours"] = null,
): BucketMember {
  return { source: collectionSource(mediaCollectionId), hours };
}

/**
 * Writes over whatever a bucket holds, as a list just read does, standing in
 * for the schedule input change around every write.
 */
export async function replaceBucket(
  db: Kysely<DatabaseSchema>,
  channelId: string,
  bucket: Bucket,
  members: BucketMember[],
  now = FIXTURE_TIME,
) {
  const held = await selectMembers(db, channelId)
    .where("bucket", "=", bucket)
    .execute();
  return new BucketRepository(db).replace(
    db,
    channelId,
    bucket,
    { fingerprint: bucketFingerprint(held.map(toMember)), members },
    now,
  );
}
