import {
  BREAK_RULES_VERSION,
  dropLoneSilences,
  type BreakCandidate,
  type BreakDetection,
  type FileState,
} from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import {
  findChapters,
  haveChaptersBeenRead,
} from "../../media-items/persistence/media-chapters.js";
import type { BreakCheckOutcome } from "../contracts.js";
import { isCheckCurrent, isKnownStamp, MAX_TRIES } from "./needs-check.js";

/** Shown to the owner, who can ask again. */
const FILE_CHANGED_REASON = "The file changed since the last media scan";

/** How a check that is being stored ended, whether or not it said so itself. */
type StoredOutcome =
  | Pick<Extract<BreakCheckOutcome, { kind: "found" }>, "kind" | "found">
  | Pick<Extract<BreakCheckOutcome, { kind: "failed" }>, "kind" | "reason">
  | { kind: "file_changed" };

/** Reads what the last check of an item left, or undefined when it had none. */
export function findLastCheck(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
) {
  return trx
    .selectFrom("media_break_scans")
    .select([
      "state",
      "tries",
      "rules_version",
      "probed_file_size as fileSize",
      "probed_file_modified_at as fileModifiedAt",
    ])
    .where("media_item_id", "=", mediaItemId)
    .executeTakeFirst();
}

/**
 * Stores how one check ended, inside the caller's transaction, and ends the
 * item's request once the file was checked or has had every try. Besides
 * removal from the catalog, the only other end of a request is
 * `endNeedlessRequests`, where the next one is chosen: no check runs of a file
 * whose own marks are enough, or that is back at a version that failed every
 * try. So whatever says nothing about the file keeps its request by giving its
 * try back. `stamp` names the version of the file that was checked; an unknown
 * one names none, so the row keeps the version it had, and with it what an
 * earlier check of that version found.
 */
export async function saveCheck(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  finishedAt: number,
  stamp: FileState["stamp"],
  outcome: StoredOutcome,
): Promise<void> {
  const end =
    outcome.kind === "found"
      ? await saveFound(trx, mediaItemId, outcome.found)
      : await saveFailure(trx, mediaItemId, stamp, outcome);
  if (end.state === "checked" || end.tries >= MAX_TRIES) {
    await trx
      .deleteFrom("media_break_requests")
      .where("media_item_id", "=", mediaItemId)
      .execute();
  }
  const columns = {
    ...end,
    ...(isKnownStamp(stamp) && {
      probed_file_size: stamp.fileSize,
      probed_file_modified_at: stamp.fileModifiedAt,
    }),
    finished_at: finishedAt,
  };
  await trx
    .insertInto("media_break_scans")
    .values({ media_item_id: mediaItemId, ...columns })
    .onConflict((conflict) =>
      conflict.column("media_item_id").doUpdateSet(columns),
    )
    .execute();
}

/**
 * Works out the scan columns a failure sets. They are few, so the row keeps
 * what the last successful check stored. If that check was of an earlier
 * version of the file, its rules version goes: the row is about to name the new
 * version, which no check has succeeded on. Once the new version has had every
 * try, what was found in the earlier one goes too, since nothing will replace
 * it and it belongs to another file.
 */
async function saveFailure(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  stamp: FileState["stamp"],
  outcome: Exclude<StoredOutcome, { kind: "found" }>,
) {
  const last = await findLastCheck(trx, mediaItemId);
  const hasFoundNothing =
    last === undefined ||
    last.rules_version === null ||
    !isCheckCurrent(last, stamp);
  const counted = last?.tries ?? 0;
  // A file that changed was not checked, so it keeps the tries it had. A failure
  // is one even if a request made during the check gave back every try.
  const tries = outcome.kind === "failed" ? Math.max(1, counted) : counted;
  const isFoundInOtherFile = hasFoundNothing && tries >= MAX_TRIES;
  if (isFoundInOtherFile) await replaceCandidates(trx, mediaItemId, []);
  return {
    ...(hasFoundNothing && { rules_version: null }),
    ...(isFoundInOtherFile && { loudness_lufs: null, took_ms: null }),
    state: "failed" as const,
    tries,
    failure_reason:
      outcome.kind === "failed" ? outcome.reason : FILE_CHANGED_REASON,
  };
}

/**
 * Replaces the item's evidence and works out the scan columns a successful
 * check sets. Silences no chapter mark could use are left out, unless the marks
 * are still to be read: they arrive with a later scan, which does not check the
 * file again.
 */
async function saveFound(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  { candidates, loudnessLufs, tookMs }: BreakDetection,
) {
  const kept = (await haveChaptersBeenRead(trx, mediaItemId))
    ? dropLoneSilences(candidates, await findChapters(trx, mediaItemId))
    : candidates;
  await replaceCandidates(trx, mediaItemId, kept);
  return {
    state: "checked" as const,
    tries: 0,
    rules_version: BREAK_RULES_VERSION,
    loudness_lufs: loudnessLufs,
    took_ms: tookMs,
    failure_reason: null,
  };
}

/** Swaps one item's evidence for new evidence, given in file order. */
async function replaceCandidates(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  candidates: readonly BreakCandidate[],
): Promise<void> {
  await trx
    .deleteFrom("media_break_candidates")
    .where("media_item_id", "=", mediaItemId)
    .execute();
  const rows = candidates.map(
    ({ instantMs, blackMs, silenceMs }, position) => ({
      media_item_id: mediaItemId,
      position,
      instant_ms: instantMs,
      black_ms: blackMs,
      silence_ms: silenceMs,
    }),
  );
  for (const chunk of parameterChunks(rows)) {
    await trx.insertInto("media_break_candidates").values(chunk).execute();
  }
}
