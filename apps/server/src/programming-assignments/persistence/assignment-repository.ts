import { randomUUID } from "node:crypto";

import {
  isSchedulableMedia,
  type MarathonSettings,
} from "@krazitv/krazi-brain";
import type { Kysely, Selectable } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { ProgrammingSourceAssignmentTable } from "../../database/schema/programming-source-assignment-table.js";
import type { RecordSources } from "../../database/writes/record-sources.js";
import {
  findMemberAssigned,
  findUnknownMember,
  toMemberSource,
  writeMembers,
} from "./assignment-members.js";
import { isPassedOver } from "../../media-collections/persistence/passed-over-members.js";
import { endStartedTurn } from "../../schedules/persistence/generated-blocks.js";
import { findRuleStretchConflict } from "../../programming-rules/rule-rows.js";
import {
  loadMarathonSettings,
  toAssignmentStretches,
  toStretchColumns,
} from "../../schedules/persistence/assignment-sources.js";
import type {
  AssignmentSettings,
  CreateAssignmentResult,
  CreateManyAssignmentsResult,
  CreateRefusal,
  DeleteAssignmentResult,
  MemberAssignedResult,
  MemberSource,
  ReorderAssignmentsResult,
  SaveMarathonSettingsResult,
  SourceAssignment,
  StretchSuggestion,
  UnknownMemberResult,
  UpdateAssignmentResult,
} from "../contracts.js";

type Executor = Kysely<DatabaseSchema>;

/**
 * Persists programming source assignments and their members. Writes take
 * the caller's pinned executor because they run only inside a schedule
 * input change, whose regeneration must commit in the same immediate
 * transaction. Callers supply `now` for the same reason: the transaction's
 * effective time, not a fresh clock read.
 */
export class AssignmentRepository {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #createId: () => string;

  // The ID source is injectable so tests can assert exact IDs.
  constructor(
    db: Kysely<DatabaseSchema>,
    options: Pick<RecordSources, "createId"> = {},
  ) {
    this.#db = db;
    this.#createId = options.createId ?? randomUUID;
  }

  /** Reads a channel's marathon chance and cooldown, or the defaults when it saved none. */
  async readMarathonSettings(channelId: string): Promise<MarathonSettings> {
    return loadMarathonSettings(this.#db, channelId);
  }

  /**
   * Saves a channel's marathon chance and cooldown. The same values write
   * nothing and report `unchanged`, so callers can skip regeneration.
   */
  async saveMarathonSettings(
    trx: Executor,
    channelId: string,
    settings: MarathonSettings,
    now: number,
  ): Promise<SaveMarathonSettingsResult> {
    const channel = await trx
      .selectFrom("channels")
      .select("id")
      .where("id", "=", channelId)
      .executeTakeFirst();
    if (channel === undefined) return { kind: "channel_not_found" };
    const current = await loadMarathonSettings(trx, channelId);
    if (
      current.chancePercent === settings.chancePercent &&
      current.minOrdinaryRounds === settings.minOrdinaryRounds
    ) {
      return { kind: "unchanged", settings: current };
    }
    const columns = {
      marathon_chance_percent: settings.chancePercent,
      marathon_min_ordinary_rounds: settings.minOrdinaryRounds,
      updated_at: now,
    };
    await trx
      .insertInto("channel_programming_settings")
      .values({ channel_id: channelId, ...columns, created_at: now })
      .onConflict((conflict) =>
        conflict.column("channel_id").doUpdateSet(columns),
      )
      .execute();
    return { kind: "saved", settings };
  }

  /**
   * Suggests an ordinary stretch for new members (programming spec 0004):
   * one program when every schedulable member is a movie, three when every
   * one is an episode, and null otherwise, including when nothing is
   * schedulable, so the editor asks. An editable setup default, never a
   * scheduling rule. The content kind comes from the same classification,
   * so the web's preset labels never disagree with the suggestion. A
   * collection's members that programming passes over do not count.
   */
  async suggestStretch(
    members: readonly MemberSource[],
  ): Promise<StretchSuggestion> {
    const collectionIds = members.flatMap((member) =>
      member.kind === "collection" ? [member.mediaCollectionId] : [],
    );
    const itemIds = members.flatMap((member) =>
      member.kind === "media_item" ? [member.mediaItemId] : [],
    );
    const rows = await this.#db
      .selectFrom("media_items")
      .leftJoin(
        "content_facts",
        "content_facts.media_item_id",
        "media_items.id",
      )
      .select([
        "media_items.status",
        "media_items.duration_ms",
        "content_facts.content_type",
      ])
      // SQLite refuses an empty IN list, so each kind joins only when present.
      .where((eb) =>
        eb.or([
          ...(itemIds.length > 0 ? [eb("media_items.id", "in", itemIds)] : []),
          ...(collectionIds.length > 0
            ? [
                eb(
                  "media_items.id",
                  "in",
                  eb
                    .selectFrom("media_collection_items")
                    .innerJoin(
                      "media_collections",
                      "media_collections.id",
                      "media_collection_items.media_collection_id",
                    )
                    .select("media_collection_items.media_item_id")
                    .where("media_collections.id", "in", collectionIds)
                    .where((inner) => inner.not(isPassedOver(inner))),
                ),
              ]
            : []),
        ]),
      )
      .execute();
    const types = new Set(
      rows
        .filter((row) =>
          isSchedulableMedia({
            status: row.status,
            durationMs: row.duration_ms,
          }),
        )
        .map((row) => row.content_type ?? "unknown"),
    );
    if (types.size === 1 && types.has("movie")) {
      return {
        ordinaryStretch: { kind: "programs", count: 1 },
        contentKind: "movies",
      };
    }
    if (types.size === 1 && types.has("episode")) {
      return {
        ordinaryStretch: { kind: "programs", count: 3 },
        contentKind: "episodes",
      };
    }
    return { ordinaryStretch: null, contentKind: null };
  }

  /** Lists a channel's assignments in saved order; an unknown channel simply has none. */
  async listForChannel(channelId: string): Promise<SourceAssignment[]> {
    const rows = await this.#db
      .selectFrom("programming_source_assignments")
      .selectAll()
      .where("channel_id", "=", channelId)
      .orderBy("assignment_order")
      .orderBy("id")
      .execute();
    const assignments: SourceAssignment[] = [];
    for (const row of rows) {
      assignments.push(await readAssignment(this.#db, row));
    }
    return assignments;
  }

  /**
   * Adds an assignment after the channel's others in saved order. A member
   * another assignment on the channel plays is refused; the check shares the
   * write's immediate transaction, so no concurrent write can race it.
   */
  async create(
    trx: Executor,
    channelId: string,
    settings: AssignmentSettings,
    now: number,
  ): Promise<CreateAssignmentResult> {
    const refused = await findCreateRefusal(trx, channelId, [settings]);
    if (refused !== undefined) return refused.refusal;
    return {
      kind: "created",
      assignment: await this.#append(trx, channelId, settings, now),
    };
  }

  /**
   * Adds several assignments in request order, all or none: every one is
   * checked, as `create` checks its one, before the first is written. The
   * caller refuses a member that two of them share.
   */
  async createMany(
    trx: Executor,
    channelId: string,
    settings: readonly AssignmentSettings[],
    now: number,
  ): Promise<CreateManyAssignmentsResult> {
    const refused = await findCreateRefusal(trx, channelId, settings);
    if (refused !== undefined) return { kind: "refused", ...refused };
    const assignments: SourceAssignment[] = [];
    for (const entry of settings) {
      assignments.push(await this.#append(trx, channelId, entry, now));
    }
    return { kind: "created", assignments };
  }

  // Writes one checked assignment last in saved order.
  async #append(
    trx: Executor,
    channelId: string,
    settings: AssignmentSettings,
    now: number,
  ): Promise<SourceAssignment> {
    const last = await trx
      .selectFrom("programming_source_assignments")
      .select((eb) => eb.fn.max("assignment_order").as("order"))
      .where("channel_id", "=", channelId)
      .executeTakeFirst();

    const row = await trx
      .insertInto("programming_source_assignments")
      .values({
        id: this.#createId(),
        channel_id: channelId,
        assignment_order: (last?.order ?? -1) + 1,
        name: settings.name,
        ...toSettingsColumns(settings),
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await writeMembers(trx, row, settings.members, now);
    return readAssignment(trx, row);
  }

  /**
   * Replaces an assignment's settings and members; one owned by another
   * channel is not found. A stretch change that would make a rule's
   * inherited ordinary and marathon pair invalid is refused naming the rule,
   * which must replace or disable its marathon first. Identical settings
   * write nothing and report `unchanged`, and a change to the name alone
   * reports `renamed`, so callers can skip regeneration for both.
   */
  async update(
    trx: Executor,
    channelId: string,
    assignmentId: string,
    settings: AssignmentSettings,
    now: number,
  ): Promise<UpdateAssignmentResult> {
    const existing = await trx
      .selectFrom("programming_source_assignments")
      .selectAll()
      .where("id", "=", assignmentId)
      .where("channel_id", "=", channelId)
      .executeTakeFirst();
    if (existing === undefined) return { kind: "not_found" };
    const current = await readAssignment(trx, existing);
    if (isSameSettings(current, settings)) {
      if (current.name === settings.name) {
        return { kind: "unchanged", assignment: current };
      }
      const row = await trx
        .updateTable("programming_source_assignments")
        .set({ name: settings.name, updated_at: now })
        .where("id", "=", assignmentId)
        .returningAll()
        .executeTakeFirstOrThrow();
      return { kind: "renamed", assignment: await readAssignment(trx, row) };
    }
    const refused =
      (await findMemberRefusal(
        trx,
        channelId,
        settings.members,
        assignmentId,
      )) ??
      (await findRuleStretchConflict(trx, assignmentId, {
        ordinary: settings.ordinaryStretch,
        marathon: settings.marathonStretch,
      }));
    if (refused !== undefined) return refused;

    // A mode or stretch change ends the started turn after the airing
    // program; member edits keep it (programming spec 0004). Leaving
    // rotation ends it through generation, which stops a turn whose
    // assignment no longer rotates, so participation is not compared here.
    const columns = toSettingsColumns(settings);
    const { participation: _, ...turnColumns } = columns;
    const { participation: __, ...currentTurnColumns } =
      toSettingsColumns(current);
    if (JSON.stringify(turnColumns) !== JSON.stringify(currentTurnColumns)) {
      await endStartedTurn(trx, channelId, assignmentId, now);
    }
    const row = await trx
      .updateTable("programming_source_assignments")
      .set({ ...columns, name: settings.name, updated_at: now })
      .where("id", "=", assignmentId)
      .returningAll()
      .executeTakeFirstOrThrow();
    await trx
      .deleteFrom("programming_assignment_members")
      .where("assignment_id", "=", assignmentId)
      .execute();
    await writeMembers(trx, row, settings.members, now);
    return { kind: "updated", assignment: await readAssignment(trx, row) };
  }

  /**
   * Saves a new assignment order for the channel. It affects how future
   * rounds are formed; the current round's pending turns stand. The same
   * order writes nothing and reports `unchanged`, so callers can skip
   * regeneration.
   */
  async reorder(
    trx: Executor,
    channelId: string,
    assignmentIds: readonly string[],
    now: number,
  ): Promise<ReorderAssignmentsResult> {
    const channel = await trx
      .selectFrom("channels")
      .select("id")
      .where("id", "=", channelId)
      .executeTakeFirst();
    if (channel === undefined) return { kind: "channel_not_found" };
    const rows = await trx
      .selectFrom("programming_source_assignments")
      .selectAll()
      .where("channel_id", "=", channelId)
      .orderBy("assignment_order")
      .orderBy("id")
      .execute();
    const current = rows.map((row) => row.id);
    if (
      new Set(assignmentIds).size !== assignmentIds.length ||
      [...assignmentIds].sort().join() !== [...current].sort().join()
    ) {
      return { kind: "mismatch", assignmentIds: current };
    }
    const changed = assignmentIds.join() !== current.join();
    if (changed) {
      for (const [order, id] of assignmentIds.entries()) {
        await trx
          .updateTable("programming_source_assignments")
          .set({ assignment_order: order, updated_at: now })
          .where("id", "=", id)
          .execute();
      }
    }
    const assignments: SourceAssignment[] = [];
    for (const id of assignmentIds) {
      const row = await trx
        .selectFrom("programming_source_assignments")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
      assignments.push(await readAssignment(trx, row));
    }
    return { kind: changed ? "reordered" : "unchanged", assignments };
  }

  /** Removes an assignment and its members; one owned by another channel is not found. */
  async delete(
    trx: Executor,
    channelId: string,
    assignmentId: string,
  ): Promise<DeleteAssignmentResult> {
    const result = await trx
      .deleteFrom("programming_source_assignments")
      .where("id", "=", assignmentId)
      .where("channel_id", "=", channelId)
      .executeTakeFirst();
    return result.numDeletedRows > 0n
      ? { kind: "deleted" }
      : { kind: "not_found" };
  }
}

// Reports the first of several new assignments the channel cannot take, by its
// place in the request. All members are asked about together, and only a
// refused request asks again per assignment, to name the one at fault.
async function findCreateRefusal(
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
async function findMemberRefusal(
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

// Reads an assignment row with its members into the shape the API uses.
async function readAssignment(
  executor: Executor,
  row: Selectable<ProgrammingSourceAssignmentTable>,
): Promise<SourceAssignment> {
  const members = await executor
    .selectFrom("programming_assignment_members")
    .selectAll()
    .where("assignment_id", "=", row.id)
    .orderBy("position")
    .execute();
  return {
    id: row.id,
    channelId: row.channel_id,
    name: row.name,
    participation: row.participation,
    playbackMode: row.playback_mode,
    ...toApiStretches(row),
    members: members.map(toMemberSource),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Flattens the settings programming reads into the assignment's own
// columns; the name is left out, since renaming changes no programming.
function toSettingsColumns(settings: AssignmentSettings) {
  const ordinary = toStretchColumns(settings.ordinaryStretch);
  const marathon =
    settings.marathonStretch === null
      ? null
      : toStretchColumns(settings.marathonStretch);
  return {
    participation: settings.participation,
    playback_mode: settings.playbackMode,
    ordinary_kind: ordinary.kind,
    ordinary_min: ordinary.min,
    ordinary_max: ordinary.max,
    marathon_kind: marathon?.kind ?? null,
    marathon_min: marathon?.min ?? null,
    marathon_max: marathon?.max ?? null,
  };
}

// Names the stored stretches as the API does.
function toApiStretches(row: Selectable<ProgrammingSourceAssignmentTable>) {
  const { ordinary, marathon } = toAssignmentStretches(row);
  return { ordinaryStretch: ordinary, marathonStretch: marathon };
}

// Compares the settings programming reads by value, so field order never
// matters and the name never counts.
function isSameSettings(
  current: AssignmentSettings,
  next: AssignmentSettings,
): boolean {
  const normalized = (settings: AssignmentSettings) =>
    JSON.stringify([
      toSettingsColumns(settings),
      settings.members.map((member) =>
        member.kind === "collection"
          ? ["collection", member.mediaCollectionId]
          : ["media_item", member.mediaItemId],
      ),
    ]);
  return normalized(current) === normalized(next);
}
