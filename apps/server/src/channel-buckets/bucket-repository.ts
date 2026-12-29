import type { Kysely, Selectable } from "kysely";

import type { ChannelBucketMemberTable } from "../database/schema/channel-bucket-member-table.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { parameterChunks } from "../database/writes/parameter-chunks.js";
import {
  findUnknownMember,
  toMemberColumns,
  toMemberSource,
} from "../programming-assignments/persistence/assignment-members.js";
import {
  BUCKETS,
  type Bucket,
  type BucketContents,
  type BucketMember,
  type ReplaceBucketResult,
} from "./contracts.js";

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

  /** Lists all six buckets in the owner's order; an unknown channel's are simply empty. */
  async listForChannel(channelId: string): Promise<BucketContents[]> {
    const rows = await selectMembers(this.#db, channelId).execute();
    return BUCKETS.map((bucket) => ({
      bucket,
      members: rows.filter((row) => row.bucket === bucket).map(toMember),
    }));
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
    const channel = await trx
      .selectFrom("channels")
      .select("id")
      .where("id", "=", channelId)
      .executeTakeFirst();
    if (channel === undefined) return { kind: "channel_not_found" };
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

// Starts a read of a channel's members, in saved order within each bucket.
function selectMembers(executor: Executor, channelId: string) {
  return executor
    .selectFrom("channel_bucket_members")
    .selectAll()
    .where("channel_id", "=", channelId)
    .orderBy("position");
}

// Flattens what a member stores beside its place in the bucket.
function toColumns({ source, hours }: BucketMember) {
  return {
    ...toMemberColumns(source),
    start_minute: hours?.startMinute ?? null,
    end_minute: hours?.endMinute ?? null,
  };
}

// Decodes one row; the table's check stores both minutes or neither.
function toMember(row: Selectable<ChannelBucketMemberTable>): BucketMember {
  const { start_minute: startMinute, end_minute: endMinute } = row;
  return {
    source: toMemberSource(row),
    hours:
      startMinute === null || endMinute === null
        ? null
        : { startMinute, endMinute },
  };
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
