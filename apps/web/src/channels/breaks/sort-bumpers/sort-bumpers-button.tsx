import { useState } from "react";
import { SortBumpersDialog } from "./sort-bumpers-dialog.js";

/**
 * **Sort bumpers…** in the Bumpers bucket. It is off while the bucket has no
 * clip that can air, since the dialog lists only those; the bucket itself says
 * why it has none.
 */
export function SortBumpersButton({
  path,
  clipCount,
}: {
  /** The Bumpers bucket's own path. */
  path: string;
  clipCount: number;
}) {
  const [sorting, setSorting] = useState(false);
  return (
    <div className="row-actions">
      <button
        type="button"
        disabled={clipCount === 0}
        onClick={() => setSorting(true)}
      >
        Sort bumpers…
      </button>
      {sorting && (
        <SortBumpersDialog path={path} onClose={() => setSorting(false)} />
      )}
    </div>
  );
}
