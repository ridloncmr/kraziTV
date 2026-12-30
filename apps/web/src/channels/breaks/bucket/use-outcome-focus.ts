import { useLayoutEffect, useRef } from "react";

/**
 * For where a dialog tells how its save went. Saving switches every control
 * off, which would drop the focus out of the dialog, so the dialog focuses this
 * element as it saves. A failure lands in it, below the rest and behind the
 * buttons unless it is brought into sight, which happens before it is painted,
 * so it never shows out of sight first however late React runs its other effects.
 */
export function useOutcomeFocus(error: Error | undefined) {
  const outcome = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (error) outcome.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  return outcome;
}
