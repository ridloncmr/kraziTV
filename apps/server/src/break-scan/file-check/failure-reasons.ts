/** The failures the owner can act on, or is told apart; the rest come from FFmpeg or ffprobe. */
export const FILE_CHANGED_REASON = "The file changed since the last media scan";
export const UNREADABLE_REASON = "The file could not be read";
export const TOO_LONG_REASON = "Looking for breaks took too long";

/** What kind of failure a stored reason names, so a screen can word it itself. */
type FailureKind = "file_changed" | "unreadable" | "took_too_long" | "other";

const KINDS: ReadonlyMap<string, FailureKind> = new Map([
  [FILE_CHANGED_REASON, "file_changed"],
  [UNREADABLE_REASON, "unreadable"],
  [TOO_LONG_REASON, "took_too_long"],
]);

/** Tells the kind of a stored failure, or null when the last check did not fail. */
export function failureKindOf(reason: string | null): FailureKind | null {
  return reason === null ? null : (KINDS.get(reason) ?? "other");
}
