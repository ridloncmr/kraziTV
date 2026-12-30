import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type {
  AssignmentSettings,
  CreateRefusal,
  MemberAssignedResult,
  MemberSource,
  UnknownMemberResult,
} from "../contracts.js";
import { findMemberAssigned, findUnknownMember } from "./assignment-members.js";

// Why a channel cannot take an assignment write, asked in the write's own
// immediate transaction before it changes anything.

type Executor = Kysely<DatabaseSchema>;

// Reports the first of several new assignments the channel cannot take, by its
// place in the request. All members are asked about together, and only a
// refused request asks again per assignment, to name the one at fault.
export async function findCreateRefusal(
  trx: Executor,
  channelId: string,
  settings: readonly AssignmentSettings[],
): Promise<CreateRefusal | undefined> {
  const channel = await trx
    .selectFrom("channels")
    .select("id")
    .where("id", "=", channelId)
    .executeTakeFirst();
  if (channel === undefined) {
    return { index: 0, refusal: { kind: "channel_not_found" } };
  }
  const members = settings.flatMap((entry) => entry.members);
  if ((await findMemberRefusal(trx, channelId, members)) === undefined) {
    return undefined;
  }
  for (const [index, entry] of settings.entries()) {
    const refusal = await findMemberRefusal(trx, channelId, entry.members);
    if (refusal !== undefined) return { index, refusal };
  }
  return undefined;
}

// Reports why an assignment on the channel cannot play these members: one the
// catalog lacks, or else one another assignment plays.
export async function findMemberRefusal(
  trx: Executor,
  channelId: string,
  members: readonly MemberSource[],
  exceptAssignmentId?: string,
): Promise<UnknownMemberResult | MemberAssignedResult | undefined> {
  return (
    (await findUnknownMember(trx, members)) ??
    (await findMemberAssigned(trx, channelId, members, exceptAssignmentId))
  );
}
