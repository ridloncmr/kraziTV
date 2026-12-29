import type {
  BreakDetectionFacts,
  BreakEvidence,
  BreakPointEdit,
} from "../contracts.js";
import { NEAR_MS } from "../detection-thresholds.js";
import { isPastIgnoredEdges } from "../ignored-edges.js";
import { isWithin } from "../time-spans.js";
import { usableChapterMarks } from "./usable-chapter-marks.js";

/** The parts of the evidence an edit reads; keeping a file whole is apart. */
type PointEvidence = Pick<BreakEvidence, "candidates" | "chapters"> & {
  edits: Omit<BreakEvidence["edits"], "noBreaks">;
};

/**
 * Works out where the owner's break points and removals are after one edit.
 * A removal is kept even where nothing is found today, so no later check can
 * bring back a break the owner took out.
 *
 * Whether a break of the owner's stands for one kraziTV found, or only passes
 * near one, is decided when it is put there. Afterward the two look the same,
 * and a check may have moved what was found.
 */
export function editBreakPoints(
  { candidates, chapters, edits }: PointEvidence,
  facts: Pick<BreakDetectionFacts, "durationMs" | "isMovie">,
  edit: BreakPointEdit,
): { addedMs: number[]; removedMs: number[] } {
  const added = new Set(edits.addedMs);
  const removed = new Set(edits.removedMs);

  if (edit.kind !== "add") {
    const fromMs = edit.kind === "move" ? edit.fromMs : edit.instantMs;
    const wasOwners = added.delete(fromMs);
    // What the owner's break stood for was removed when it was put there. A new
    // removal here would also take out a found break it was only near.
    if (edit.kind === "remove" || !wasOwners) removed.add(fromMs);
  }
  if (edit.kind !== "remove") {
    const toMs = edit.kind === "move" ? edit.toMs : edit.instantMs;
    // Only what could be a break can be given back: silence alone, or a mark or
    // black the trust rules ignore, never is.
    const breaksMs = [
      ...candidates
        .filter(
          ({ blackMs, instantMs }) =>
            blackMs > 0 && isPastIgnoredEdges(instantMs, facts),
        )
        .map(({ instantMs }) => instantMs),
      ...usableChapterMarks(chapters, facts).map(({ startMs }) => startMs),
    ];
    // Nor can one the owner already moved or removed.
    const openMs = breaksMs.filter(
      (instantMs) =>
        ![...removed].some((other) => isWithin(NEAR_MS, instantMs, other)),
    );
    const isAccepted = edit.kind === "add" && breaksMs.includes(toMs);
    // Twice as near as counts, because a later check may find one closer by. The
    // price: if another break within 6 seconds had already been found, or marked
    // by a chapter, when the owner put theirs there, one first found there later
    // comes back when theirs moves on. How far a check really moves one is not
    // measured, so the margin stays wide.
    const isNearOne = openMs.some((instantMs) =>
      isWithin(2 * NEAR_MS, instantMs, toMs),
    );
    const standsForPlace = removed.delete(toMs) || isAccepted || !isNearOne;
    added.add(toMs);
    // Beside it, since only one of the two can be stored for an instant.
    if (standsForPlace) removed.add(firstFreeAfter(added, toMs));
  }
  return { addedMs: [...added], removedMs: [...removed] };
}

/** The first millisecond after an instant where the owner has no break. */
function firstFreeAfter(added: ReadonlySet<number>, instantMs: number): number {
  let freeMs = instantMs + 1;
  while (added.has(freeMs)) freeMs += 1;
  return freeMs;
}
