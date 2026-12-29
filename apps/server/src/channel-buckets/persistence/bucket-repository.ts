import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import { findUnknownMember } from "../../programming-assignments/persistence/assignment-members.js";
import { findChannelEnabled } from "../../schedules/persistence/schedule-repository.js";
import { selectMembers, toColumns, toMember } from "./bucket-rows.js";
import type {
  Bucket,
  BucketMember,
  ReplaceBucketResult,
  ResolvedBucket,
} from "../contracts.js";
import { resolveBuckets } from "./resolve-buckets.js";

type Executor = Kysely<DatabaseSchema>;

/**
 * Persists what each channel's buckets hold. The write takes the caller's
 * pinned executor and effective time because it runs only inside a schedule
 * input change, whose regeneration commits in the same immediate transaction.
 */
export class BucketRepository {
  readonly #db: Kysely<DatabaseSchema>;

  // Reads take this handle; a write is given the transaction it belongs to.
  constructor(db: Kysely<DatabaseSchema>) {
    this.#db = db;
  }

  /**
   * Reads all six buckets in the owner's order with what each can air, or
   * undefined for an unknown channel; `only` reads just the ones named. One
   * transaction, so a bucket's counts and members always belong together.
   */
  async readForChannel(
    channelId: string,
    only?: readonly Bucket[],
  ): Promise<ResolvedBucket[] | undefined> {
    return this.#db
      .transaction()
      .execute(async (trx) =>
        (await findChannelEnabled(trx, channelId)) === undefined
          ? undefined
          : resolveBuckets(trx, channelId, only),
      );
  }

  /**
   * Replaces one bucket's members, in the order given. Members already stored
   * that way write nothing and report `unchanged`, so callers can skip
   * regeneration. The caller has refused a source named twice; the unique
   * indexes remain the final guard.
   */
  async replace(
    trx: Executor,
    channelId: string,
    bucket: Bucket,
    members: BucketMember[],
    now: number,
  ): Promise<ReplaceBucketResult> {
    if ((await findChannelEnabled(trx, channelId)) === undefined) {
      return { kind: "channel_not_found" };
    }
    const unknown = await findUnknownMember(
      trx,
      members.map(({ source }) => source),
    );
    if (unknown !== undefined) return unknown;

    const contents = { bucket, members };
    const current = (
      await selectMembers(trx, channelId).where("bucket", "=", bucket).execute()
    ).map(toMember);
    if (isSameMembers(current, members)) return { kind: "unchanged", contents };

    await trx
      .deleteFrom("channel_bucket_members")
      .where("channel_id", "=", channelId)
      .where("bucket", "=", bucket)
      .execute();
    const rows = members.map((member, position) => ({
      channel_id: channelId,
      bucket,
      position,
      ...toColumns(member),
      created_at: now,
    }));
    for (const chunk of parameterChunks(rows)) {
      await trx.insertInto("channel_bucket_members").values(chunk).execute();
    }
    return { kind: "replaced", contents };
  }
}

// Compares members by their stored form, so field order never matters.
function isSameMembers(
  current: readonly BucketMember[],
  next: readonly BucketMember[],
): boolean {
  return (
    JSON.stringify(current.map(toColumns)) ===
    JSON.stringify(next.map(toColumns))
  );
}
