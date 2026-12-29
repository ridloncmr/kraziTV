import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import type { BreaksFilter } from "../../media-items/contracts.js";
import type { BreakSummary } from "../contracts.js";
import { summarizeBreaks } from "./read-item-breaks.js";

/**
 * Keeps the items whose breaks match any of the values, in the order given.
 * Trust is worked out rather than stored, so SQL cannot ask for it. Yields
 * between chunks, because a list of the whole catalog is thousands of files and
 * every channel on the air shares this thread.
 */
export async function filterByBreaks(
  db: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
  values: readonly BreaksFilter[],
): Promise<string[]> {
  const kept: string[] = [];
  for (const chunk of parameterChunks(mediaItemIds)) {
    await yieldToEventLoop();
    const summaries = await summarizeBreaks(db, chunk);
    for (const id of chunk) {
      const summary = summaries.get(id);
      if (summary && values.some((value) => matchesBreaks(summary, value))) {
        kept.push(id);
      }
    }
  }
  return kept;
}

/**
 * Whether one value is true of a file. Several can be: a file using its chapter
 * marks also has breaks, as may an unchecked one. Every file matches at least
 * one, so none is out of the owner's reach.
 */
export function matchesBreaks(
  { trustedCount, usesChapterMarks, isChecked }: BreakSummary,
  value: BreaksFilter,
): boolean {
  switch (value) {
    case "has_breaks":
      return trustedCount > 0;
    case "none_found":
      return isChecked && trustedCount === 0;
    case "uses_chapter_marks":
      return usesChapterMarks;
    case "not_checked":
      return !isChecked && !usesChapterMarks;
  }
}
