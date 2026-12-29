import type { Kysely, Selectable } from "kysely";

import type { ChannelBucketMemberTable } from "../../database/schema/channel-bucket-member-table.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  toMemberColumns,
  toMemberSource,
} from "../../programming-assignments/persistence/assignment-members.js";
import type { BucketMember } from "../contracts.js";

/** Starts a read of a channel's members, in saved order within each bucket. */
export function selectMembers(
  executor: Kysely<DatabaseSchema>,
  channelId: string,
) {
  return executor
    .selectFrom("channel_bucket_members")
    .selectAll("channel_bucket_members")
    .where("channel_bucket_members.channel_id", "=", channelId)
    .orderBy("channel_bucket_members.position");
}

/** Flattens what a member stores beside its place in the bucket. */
export function toColumns({ source, hours }: BucketMember) {
  return {
    ...toMemberColumns(source),
    start_minute: hours?.startMinute ?? null,
    end_minute: hours?.endMinute ?? null,
  };
}

/** Decodes one row; the table's check stores both minutes or neither. */
export function toMember(
  row: Selectable<ChannelBucketMemberTable>,
): BucketMember {
  const { start_minute: startMinute, end_minute: endMinute } = row;
  return {
    source: toMemberSource(row),
    hours:
      startMinute === null || endMinute === null
        ? null
        : { startMinute, endMinute },
  };
}
