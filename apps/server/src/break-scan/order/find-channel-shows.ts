import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { loadReservations } from "../../reservations/persistence/reservation-rows.js";
import { loadProgrammingAssignments } from "../../schedules/persistence/assignment-sources.js";

/**
 * Lists every media item the channels' assignments and unended reservations can
 * air, each once, through the reads scheduling uses. One transaction per
 * channel, so its programming is read whole without holding up every other
 * query for all of them.
 */
export async function findChannelShows(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
  now: number,
): Promise<string[]> {
  const found = new Set<string>();
  for (const channelId of channelIds) {
    const { assignments, reservations } = await db
      .transaction()
      .execute(async (trx) => ({
        assignments: await loadProgrammingAssignments(trx, channelId),
        reservations: await loadReservations(trx, channelId, now),
      }));
    const media = [
      ...assignments.flatMap(({ members }) =>
        members.flatMap((member) =>
          member.kind === "collection" ? member.members : [member.media],
        ),
      ),
      ...reservations.flatMap(({ source }) =>
        source.kind === "collection" ? source.members : source.items,
      ),
    ];
    for (const { id } of media) found.add(id);
  }
  return [...found];
}
