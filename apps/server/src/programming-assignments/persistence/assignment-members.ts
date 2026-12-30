import type { Kysely, Selectable } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import type { ProgrammingAssignmentMemberTable } from "../../database/schema/programming-assignment-member-table.js";
import type { ProgrammingSourceAssignmentTable } from "../../database/schema/programming-source-assignment-table.js";
import { collectionExists } from "../../media-collections/persistence/collection-rows.js";
import { findUnknownMediaItemIds } from "../../media-items/persistence/media-item-repository.js";
import type {
  MemberAssignedResult,
  MemberSource,
  UnknownMemberResult,
} from "../contracts.js";

// The member rows of programming source assignments: written in saved
// order, decoded, and checked before an assignment write. A channel's buckets
// hold the same members, so they share the columns and the catalog check.
// Every function that reads or writes takes the caller's executor, the
// write's immediate transaction.

type Executor = Kysely<DatabaseSchema>;

// Inserts an assignment's members in saved order, replacing none.
export async function writeMembers(
  trx: Executor,
  assignment: Pick<
    Selectable<ProgrammingSourceAssignmentTable>,
    "id" | "channel_id"
  >,
  members: readonly MemberSource[],
  now: number,
): Promise<void> {
  const rows = members.map((member, position) => ({
    assignment_id: assignment.id,
    channel_id: assignment.channel_id,
    position,
    ...toMemberColumns(member),
    created_at: now,
  }));
  for (const chunk of parameterChunks(rows)) {
    await trx
      .insertInto("programming_assignment_members")
      .values(chunk)
      .execute();
  }
}

// Flattens a member into the columns every table of members stores it in.
export function toMemberColumns(member: MemberSource) {
  return member.kind === "collection"
    ? {
        source_kind: "collection" as const,
        media_collection_id: member.mediaCollectionId,
        media_item_id: null,
      }
    : {
        source_kind: "media_item" as const,
        media_collection_id: null,
        media_item_id: member.mediaItemId,
      };
}

// Decodes a row's member columns; the table's check makes a mismatch corruption.
export function toMemberSource(
  row: Pick<
    Selectable<ProgrammingAssignmentMemberTable>,
    "media_collection_id" | "media_item_id"
  >,
): MemberSource {
  if (row.media_collection_id !== null) {
    return { kind: "collection", mediaCollectionId: row.media_collection_id };
  }
  if (row.media_item_id !== null) {
    return { kind: "media_item", mediaItemId: row.media_item_id };
  }
  throw new Error("A member row names neither a collection nor a media item");
}

// Identifies a member by kind and ID, whatever its field order.
export function memberKey(member: MemberSource): string {
  return member.kind === "collection"
    ? `collection:${member.mediaCollectionId}`
    : `media_item:${member.mediaItemId}`;
}

// Reports the first member another assignment on the channel already
// plays; the per-channel unique indexes remain the final guard. Only the
// members asked about are read, however many files the channel holds.
export async function findMemberAssigned(
  executor: Executor,
  channelId: string,
  members: readonly MemberSource[],
  exceptAssignmentId?: string,
): Promise<MemberAssignedResult | undefined> {
  const assigned = new Map<string, string>();
  // One statement per kind: SQLite answers both in one `or` by walking every
  // member of the channel, not by index.
  for (const column of ["media_item_id", "media_collection_id"] as const) {
    const ids = members.flatMap(
      (member) => toMemberColumns(member)[column] ?? [],
    );
    if (ids.length === 0) continue;
    let query = executor
      .selectFrom("programming_assignment_members")
      .select(["assignment_id", "media_collection_id", "media_item_id"])
      .where("channel_id", "=", channelId)
      .where(column, "in", jsonIdList(ids));
    if (exceptAssignmentId !== undefined) {
      query = query.where("assignment_id", "!=", exceptAssignmentId);
    }
    for (const row of await query.execute()) {
      assigned.set(memberKey(toMemberSource(row)), row.assignment_id);
    }
  }
  for (const member of members) {
    const assignmentId = assigned.get(memberKey(member));
    if (assignmentId !== undefined) {
      return { kind: "member_assigned", member, assignmentId };
    }
  }
  return undefined;
}

// Reports the first member the catalog does not hold; the foreign keys remain
// the final guard. Files are asked about together, because each question reads
// the whole catalog inside the caller's write, and a bucket can hold thousands.
export async function findUnknownMember(
  executor: Executor,
  members: readonly MemberSource[],
): Promise<UnknownMemberResult | undefined> {
  const mediaItemIds = members.flatMap((member) =>
    member.kind === "media_item" ? [member.mediaItemId] : [],
  );
  const unknownItemIds = new Set(
    mediaItemIds.length === 0
      ? []
      : await findUnknownMediaItemIds(executor, mediaItemIds),
  );
  for (const member of members) {
    if (member.kind === "collection") {
      if (!(await collectionExists(executor, member.mediaCollectionId))) {
        return {
          kind: "unknown_collection",
          mediaCollectionId: member.mediaCollectionId,
        };
      }
    } else if (unknownItemIds.has(member.mediaItemId)) {
      return { kind: "unknown_media_item", mediaItemId: member.mediaItemId };
    }
  }
  return undefined;
}
