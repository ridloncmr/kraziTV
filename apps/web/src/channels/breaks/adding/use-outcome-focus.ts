import { useEffect, useRef } from "react";

/**
 * For where a dialog tells how its save went. Saving switches every control
 * off, which would drop the focus out of the dialog, so the dialog focuses this
 * element as it saves. A failure lands in it, below the rest and behind the
 * buttons unless it is brought into sight.
 */
export function useOutcomeFocus(error: Error | undefined) {
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) outcome.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  return outcome;
}
