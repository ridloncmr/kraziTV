import type { ProgrammingAssignment, Reservation } from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { loadProgrammingRules } from "../../programming-rules/rule-rows.js";
import { loadReservations } from "../../reservations/persistence/reservation-rows.js";
import {
  loadMarathonSettings,
  loadProgrammingAssignments,
} from "./assignment-sources.js";
import {
  loadProgress,
  progressKey,
  readRestoredProgress,
} from "./collection-progress.js";
import { loadBreakInputs } from "./breaks/break-inputs.js";
import { loadLatestTurn } from "./generated-blocks.js";
import { loadInfomercialInputs } from "./infomercial-inputs.js";
import { listRestorableEntriesFrom } from "./schedule-repository.js";

/**
 * Loads everything kraziPlan reads from storage for a channel generating
 * from `startsAt`. Without `keptBefore` it reads the state as stored, as
 * generation continues it; with it, it reads what a regeneration from that
 * boundary would keep: the latest turn and aired totals before it, and where
 * every collection and every bucket's shuffle would resume, the infomercials'
 * included. Only reservations ending
 * after the latest turn began can still matter to generation. The schedule
 * writer and previews share it, so a preview reads what a write would; one of
 * a reservation not yet saved passes it as `previewed`, since a save would read
 * its collection's progress too.
 */
export async function loadProgrammingInputs(
  trx: Kysely<DatabaseSchema>,
  channelId: string,
  startsAt: number,
  keptBefore?: number,
  previewed?: Reservation,
) {
  const assignments = await loadProgrammingAssignments(trx, channelId);
  const latestTurn = await loadLatestTurn(trx, channelId, keptBefore);
  const reservations = await loadReservations(
    trx,
    channelId,
    Math.min(latestTurn?.block.startsAt ?? startsAt, startsAt),
  );
  const collections = [
    ...assignedCollections(assignments),
    ...reservedCollections(reservations),
  ];
  const stored = await loadProgress(trx, channelId, [
    ...collections,
    ...reservedCollections(previewed === undefined ? [] : [previewed]),
  ]);
  const restored =
    keptBefore === undefined
      ? []
      : await readRestoredProgress(
          trx,
          channelId,
          await listRestorableEntriesFrom(trx, channelId, keptBefore),
          keptBefore,
        );
  const restoredKeys = new Set(restored.map(progressKey));
  return {
    assignments,
    rules: await loadProgrammingRules(trx, channelId),
    reservations,
    collections,
    marathons: await loadMarathonSettings(trx, channelId),
    breaks: await loadBreakInputs(
      trx,
      channelId,
      assignments,
      startsAt,
      keptBefore,
    ),
    infomercials: await loadInfomercialInputs(trx, channelId, keptBefore),
    latestTurn,
    progress: [
      ...stored.filter((entry) => !restoredKeys.has(progressKey(entry))),
      ...restored,
    ],
  };
}

/**
 * Lists each collection the reservations play, with its mode and members,
 * because a collection reservation consumes the same progress a generated
 * turn does and its order is the one the schedule follows.
 */
function reservedCollections(reservations: readonly Reservation[]) {
  return reservations.flatMap(({ source }) =>
    source.kind === "collection"
      ? [
          {
            mediaCollectionId: source.mediaCollectionId,
            playbackMode: source.playbackMode,
            members: source.members,
          },
        ]
      : [],
  );
}

/**
 * Lists each collection the assignments play, with the mode its assignment
 * plays it in and its members, so generation loads their progress and a
 * new schedule records the order each metadata mode follows.
 */
function assignedCollections(assignments: readonly ProgrammingAssignment[]) {
  return assignments.flatMap(({ playbackMode, members }) =>
    playbackMode === null
      ? []
      : members.flatMap((member) =>
          member.kind === "collection"
            ? [
                {
                  mediaCollectionId: member.mediaCollectionId,
                  playbackMode,
                  members: member.members,
                },
              ]
            : [],
        ),
  );
}
