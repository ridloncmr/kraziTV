import type { ClipType } from "../http/contracts/media.js";
import { CLIP_TYPE_LABELS } from "./clip-type-label.js";

/**
 * Names a type beside a title or path where no column has room for it, and
 * nothing for a show, which is what a file is unless the owner said otherwise.
 */
export function ClipTypeBadge({ clipType }: { clipType: ClipType }) {
  if (clipType === "show") return null;
  return <span className="row-badge">{CLIP_TYPE_LABELS[clipType]}</span>;
}
