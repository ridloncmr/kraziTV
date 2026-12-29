import { useEffect, useRef } from "react";
import { useSettled } from "../../../controls/settled-value/use-settled.js";
import { BreakFrame } from "../break-frame.js";
import { breakTime } from "../break-time.js";
import {
  CANNOT_PLAY,
  GETTING_READY,
  PLAY_FROM_HERE,
} from "../breaks-dialog-words.js";
import type { useBreakPreview } from "./use-break-preview.js";

/**
 * The picture where the owner is looking, or the clip playing there. The player
 * has the browser's own controls, so it can be paused where a break belongs.
 */
export function BreakPreview({
  itemId,
  preview,
}: {
  itemId: string;
  preview: ReturnType<typeof useBreakPreview>;
}) {
  const { positionMs, clip } = preview;
  const settledMs = useSettled(positionMs);
  const box = useRef<HTMLDivElement>(null);
  // A break played from far down the list would play out of view.
  useEffect(() => {
    if (preview.loading) box.current?.scrollIntoView({ block: "nearest" });
  }, [preview.loading]);
  return (
    <div ref={box} className="break-preview">
      {clip ? (
        <video
          ref={preview.video}
          className="break-frame"
          src={clip.url}
          autoPlay
          controls
          playsInline
          onTimeUpdate={preview.follow}
          onError={preview.cannotPlay}
        />
      ) : (
        <BreakFrame
          itemId={itemId}
          atMs={settledMs}
          alt={`The picture at ${breakTime(settledMs)}`}
        />
      )}
      <div className="break-preview-actions">
        <span className="break-time">{breakTime(positionMs)}</span>
        <button onClick={preview.playFromHere}>{PLAY_FROM_HERE}</button>
      </div>
      <div aria-live="polite">
        {preview.loading && <p role="status">{GETTING_READY}</p>}
        {preview.failed && (
          <p role="alert" className="error-message">
            {CANNOT_PLAY}
          </p>
        )}
      </div>
    </div>
  );
}
