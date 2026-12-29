import type { BreakPoint } from "../../../http/contracts/break-scan.js";
import { BreakFrame } from "../break-frame.js";
import { breakTime } from "../break-time.js";
import { useSeen } from "./use-seen.js";

/** How far past the black the pictures are, so they show the scenes it parts. */
const CLEAR_OF_BLACK_MS = 1_000;

/**
 * The scenes a break would come between, asked for once the row is in view. A
 * break is in the middle of the black, so each picture is taken beyond its end.
 */
export function BreakFrames({
  itemId,
  durationMs,
  point: { instantMs, blackMs },
}: {
  itemId: string;
  durationMs: number;
  point: BreakPoint;
}) {
  const { element, isSeen } = useSeen<HTMLDivElement>();
  const reach = Math.round(blackMs / 2) + CLEAR_OF_BLACK_MS;
  const beforeMs = Math.max(0, instantMs - reach);
  const afterMs = Math.min(durationMs - 1, instantMs + reach);
  return (
    <div ref={element} className="break-frames">
      {[
        { atMs: beforeMs, alt: `Just before ${breakTime(instantMs)}` },
        { atMs: afterMs, alt: `Just after ${breakTime(instantMs)}` },
      ].map(({ atMs, alt }) =>
        isSeen ? (
          <BreakFrame key={alt} itemId={itemId} atMs={atMs} alt={alt} />
        ) : (
          <span key={alt} className="break-frame" />
        ),
      )}
    </div>
  );
}
