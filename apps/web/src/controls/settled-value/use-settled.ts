import { useEffect, useState } from "react";

const SETTLE_DELAY_MS = 250;

/**
 * Gives a value once it has stopped changing for a moment, so typing or
 * dragging does not ask the server for everything on the way.
 */
export function useSettled<T extends string | number>(value: T): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SETTLE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}
