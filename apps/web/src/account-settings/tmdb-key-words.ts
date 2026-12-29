import { filesWords } from "../controls/formatting/files-words.js";

/**
 * What Account Settings says once Set up TMDB saved a key (spec 0006):
 * how many files the lookup it started covers, or, when it started none or
 * could not start, only that the key is saved; whatever is left over, the
 * tray offers again.
 */
export function keySavedSentence(lookupCount: number): string {
  if (lookupCount === 0) return "Your TMDB key is saved.";
  return `kraziTV is looking up ${filesWords(lookupCount)} on TMDB. Keep working; the tray will tell you when it's done.`;
}
