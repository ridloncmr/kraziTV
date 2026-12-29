import { useEffect, useState } from "react";

const SEARCH_DELAY_MS = 250;

/**
 * Gives typed search text, trimmed, once the owner pauses, so a list does not
 * ask the server for every letter.
 */
export function useSettledSearch(search: string): string {
  const [settled, setSettled] = useState(search.trim());
  useEffect(() => {
    const timer = setTimeout(() => setSettled(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);
  return settled;
}
