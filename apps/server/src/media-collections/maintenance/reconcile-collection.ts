import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Kysely } from "kysely";

import { toSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { readStoredCriterion } from "../criteria/collection-criterion.js";
import { matchMembership } from "../criteria/match-criterion.js";
import type { AutomaticEditResult, MatchableItem } from "../contracts.js";
import { readExcludedIds } from "../exclusions/excluded-items.js";
import { findChannelsUsingCollections } from "../persistence/channels-using-collection.js";
import { selectMemberIds } from "../persistence/collection-rows.js";
import { writeMembership } from "../persistence/replace-collection-members.js";

const UNREADABLE_CRITERION =
  "This collection's saved criterion cannot be read, so it is not maintained";

/**
 * Brings one automatic collection's membership in line with its criterion,
 * exclusions, and `items`, inside the caller's schedule transaction, and
 * records the result. Membership is written, and channels named, only when
 * it differs, so an unchanged collection regenerates nothing. Returns the
 * channels drawing from it whose schedules must regenerate. Without
 * `keepUnknownMembers`, as after a criterion change, a member whose TMDB
 * data expired is not kept merely because it was a member. The event loop gets
 * a turn before matching and before writing, so a pass over many collections
 * never holds up a stream for all of them; the caller's transaction keeps
 * `items` true meanwhile.
 */
export async function reconcileCollection(
  trx: Kysely<DatabaseSchema>,
  collection: { id: string; criterion: string | null },
  items: readonly MatchableItem[],
  now: number,
  options: { keepUnknownMembers: boolean } = { keepUnknownMembers: true },
): Promise<string[]> {
  const criterion =
    collection.criterion === null
      ? undefined
      : readStoredCriterion(collection.criterion);
  if (criterion === undefined) {
    await recordError(trx, collection.id, UNREADABLE_CRITERION);
    return [];
  }
  await yieldToEventLoop();
  const current = await selectMemberIds(trx, collection.id);
  const { members, incomplete } = matchMembership(
    criterion,
    items,
    options.keepUnknownMembers ? current : [],
    await readExcludedIds(trx, collection.id),
  );
  const matched = members.map((item) => item.id);
  const changed = !sameOrder(current, matched);
  if (changed) {
    await yieldToEventLoop();
    await writeMembership(trx, collection.id, matched, now);
  }
  await trx
    .updateTable("media_collections")
    .set({
      maintained_at: now,
      maintenance_error: null,
      maintenance_incomplete: toSqliteBoolean(incomplete),
    })
    .where("id", "=", collection.id)
    .execute();
  return changed ? findChannelsUsingCollections(trx, [collection.id], now) : [];
}

/**
 * Reads the automatic collection an owner's edit targets, or the refusal
 * that edit answers with: unknown, or manual and so without a criterion or
 * exclusions. Read inside the edit's transaction, so a deletion or
 * conversion committed first always wins.
 */
export async function findAutomaticCollection(
  trx: Kysely<DatabaseSchema>,
  id: string,
): Promise<
  | { id: string; criterion: string | null }
  | Exclude<AutomaticEditResult, { kind: "changed" }>
> {
  const collection = await trx
    .selectFrom("media_collections")
    .select(["id", "criterion", "maintenance_mode"])
    .where("id", "=", id)
    .executeTakeFirst();
  if (collection === undefined) return { kind: "not_found" };
  if (collection.maintenance_mode === "manual") return { kind: "manual" };
  return { id: collection.id, criterion: collection.criterion };
}

// Records one collection's own failure, leaving the others' passes alone.
async function recordError(
  trx: Kysely<DatabaseSchema>,
  id: string,
  message: string,
): Promise<void> {
  await trx
    .updateTable("media_collections")
    .set({ maintenance_error: message })
    .where("id", "=", id)
    .execute();
}

// Whether two ordered ID lists hold the same IDs in the same order.
function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}
