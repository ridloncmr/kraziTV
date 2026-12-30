import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { memberKey } from "../persistence/assignment-members.js";
import type { AssignmentRepository } from "../persistence/assignment-repository.js";
import type {
  AssignmentSettings,
  MemberRepeatedResult,
  SourceAssignment,
} from "../contracts.js";
import { BatchCreateRefusedError } from "./batch-create-refused-error.js";

/**
 * Creates several assignments for one channel, all or nothing, inside the
 * caller's schedule input change, so the batch regenerates and advances
 * the revisions once. Each appends to saved order in request order. A
 * refusal throws `BatchCreateRefusedError` before anything is written.
 */
export async function createAssignments(
  assignments: AssignmentRepository,
  trx: Kysely<DatabaseSchema>,
  channelId: string,
  settings: readonly AssignmentSettings[],
  now: number,
): Promise<{ kind: "created"; assignments: SourceAssignment[] }> {
  const repeated = findRepeatedMember(settings);
  if (repeated !== undefined) {
    throw new BatchCreateRefusedError(repeated.index, repeated.refusal);
  }
  const result = await assignments.createMany(trx, channelId, settings, now);
  if (result.kind === "refused") {
    throw new BatchCreateRefusedError(result.index, result.refusal);
  }
  return result;
}

// Finds the first assignment playing a member an earlier one in the request plays.
function findRepeatedMember(
  settings: readonly AssignmentSettings[],
): { index: number; refusal: MemberRepeatedResult } | undefined {
  const firstIndex = new Map<string, number>();
  for (const [index, entry] of settings.entries()) {
    for (const member of entry.members) {
      const earlier = firstIndex.get(memberKey(member));
      if (earlier !== undefined && earlier !== index) {
        return {
          index,
          refusal: {
            kind: "member_repeated",
            member,
            assignmentIndex: earlier,
          },
        };
      }
      firstIndex.set(memberKey(member), index);
    }
  }
  return undefined;
}
