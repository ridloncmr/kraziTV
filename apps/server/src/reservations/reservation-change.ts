import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { findAiringItem } from "../playout/persistence/playout-reads.js";
import { findInterruptionStart } from "../playout/persistence/playout-repository.js";
import { channelInputChange } from "../schedules/channel-input-change.js";
import type { ScheduleInputChange } from "../schedules/contracts.js";
import { advanceScheduleRevision } from "../schedules/persistence/schedule-repository.js";
import { AiringOffAirConflictError } from "./airing-off-air-conflict-error.js";

/**
 * Wraps a reservation write as a channel input change that regenerates the
 * channel when the write reports `changedKind`, and advances its schedule
 * revision exactly once in the same commit even when no entry changed, because
 * a reservation also decides planned off-air time (ADR 0024). The planned
 * off-air time airing before the write must end where it did after the
 * regeneration; otherwise the whole commit rolls back with
 * `AiringOffAirConflictError`, so no routine write can move an airing resume
 * time. Only an interrupting reservation starting inside that off-air interval,
 * before or after the write, may move it, and so may ending a running
 * reservation early (`endsEarly`): a cut, a withdrawn one, or an early end is
 * the owner's explicit choice (ADR 0015).
 */
export function reservationChange<T extends { kind: string }>(
  channelId: string,
  changedKind: T["kind"],
  write: (trx: Kysely<DatabaseSchema>, now: number) => Promise<T>,
  { endsEarly = false }: { endsEarly?: boolean } = {},
): ScheduleInputChange<T> {
  const change = channelInputChange(channelId, changedKind, write);
  return async (trx, now) => {
    const airing = await findAiringItem(trx, channelId, now);
    const cutBefore =
      airing?.kind === "off_air" &&
      (await findInterruptionStart(trx, channelId, now, airing.endsAt)) !==
        undefined;
    const changed = await change(trx, now);
    if (changed.affectedChannelIds.length === 0) return changed;
    return {
      ...changed,
      afterRegeneration: async (trx, advanced) => {
        if (airing?.kind === "off_air" && !cutBefore && !endsEarly) {
          const after = await findAiringItem(trx, channelId, now);
          const moved =
            after?.kind !== "off_air" || after.endsAt !== airing.endsAt;
          if (
            moved &&
            (await findInterruptionStart(
              trx,
              channelId,
              now,
              airing.endsAt,
            )) === undefined
          ) {
            throw new AiringOffAirConflictError(airing.endsAt);
          }
        }
        if (!advanced.has(channelId)) {
          await advanceScheduleRevision(trx, channelId, now, {
            programmingChanged: true,
          });
        }
      },
    };
  };
}
