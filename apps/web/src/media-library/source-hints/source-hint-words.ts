import { displayCount } from "../../controls/formatting/display-count.js";
import type { SourceHints } from "../../http/contracts/media.js";

/** Names a shape hint the same way where it is chosen and where it is shown. */
export function shapeHintLabel(shape: "4:3" | "16:9"): string {
  return `${shape} inside black bars`;
}

/**
 * Says how many files a save reached. The server counts files whose hints
 * were already the same, so the sentence says what they have now, which is
 * true of every one of them, and never that each one changed.
 */
export function savedHintsMessage(count: number, hints: SourceHints): string {
  const files =
    count === 1 ? "1 file now has" : `${displayCount(count)} files now have`;
  return hasHints(hints)
    ? `${files} these playback hints.`
    : `${files} no playback hints.`;
}

/** Whether any hint is set; the server stores nothing for all defaults. */
export function hasHints(hints: SourceHints): boolean {
  return hints.interlaced !== null || hints.shape !== null || hints.playSafe;
}
