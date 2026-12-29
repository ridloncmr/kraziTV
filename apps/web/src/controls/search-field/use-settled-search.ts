import { useSettled } from "../settled-value/use-settled.js";

/**
 * Gives typed search text, trimmed, once the owner pauses, so a list does not
 * ask the server for every letter.
 */
export function useSettledSearch(search: string): string {
  return useSettled(search.trim());
}
