import { useState } from "react";
import { apiUrl, resourcePath } from "../../http/api-client.js";
import { NO_PICTURE } from "./breaks-dialog-words.js";

/**
 * One still picture of a file, made as it is asked for, in a box that keeps its
 * size until it arrives. A place without a picture says so, remembered by
 * address, so the next place tries again.
 */
export function BreakFrame({
  itemId,
  atMs,
  alt,
}: {
  itemId: string;
  atMs: number;
  alt: string;
}) {
  const src = apiUrl(
    `${resourcePath("media-items", itemId)}/break-previews/frame?atMs=${atMs}`,
  );
  const [failedSrc, setFailedSrc] = useState<string>();
  return failedSrc === src ? (
    <span className="break-frame">{NO_PICTURE}</span>
  ) : (
    <img
      className="break-frame"
      src={src}
      alt={alt}
      onError={() => setFailedSrc(src)}
    />
  );
}
