// Compares the breaks the detector trusted with a file's own chapter marks,
// which were hidden from it. Pure, so it is tested without media.

/**
 * How far a trusted point may be from a mark and still have found it. This is
 * the test's own target from the spec, so tuning the rules never moves it.
 */
export const FOUND_WITHIN_MS = 3_000;

/**
 * Splits one file's marks into found and missed, and its trusted points into
 * those on a mark and those with none near. The last are unknown, not wrong,
 * since marks do not cover every good place.
 */
export function compareWithMarks(marksMs, trustedMs) {
  const isNearAny = (instantMs, others) =>
    others.some((other) => Math.abs(other - instantMs) <= FOUND_WITHIN_MS);
  return {
    foundMs: marksMs.filter((mark) => isNearAny(mark, trustedMs)),
    missedMs: marksMs.filter((mark) => !isNearAny(mark, trustedMs)),
    onMarkMs: trustedMs.filter((point) => isNearAny(point, marksMs)),
    unmatchedMs: trustedMs.filter((point) => !isNearAny(point, marksMs)),
  };
}

/** Adds up comparisons, counting every mark and point once whatever its file. */
export function summarize(comparisons) {
  const count = (key) =>
    comparisons.reduce((sum, comparison) => sum + comparison[key].length, 0);
  const found = count("foundMs");
  const marks = found + count("missedMs");
  const onMark = count("onMarkMs");
  const trusted = onMark + count("unmatchedMs");
  const withoutBreaks = comparisons.filter(
    ({ onMarkMs, unmatchedMs }) => onMarkMs.length + unmatchedMs.length === 0,
  ).length;
  return {
    files: comparisons.length,
    withoutBreaks,
    withoutBreaksShare: share(withoutBreaks, comparisons.length),
    marks,
    found,
    foundShare: share(found, marks),
    trusted,
    onMark,
    onMarkShare: share(onMark, trusted),
  };
}

/** A part of a whole, or null when there is no whole to take it from. */
function share(part, whole) {
  return whole === 0 ? null : part / whole;
}
