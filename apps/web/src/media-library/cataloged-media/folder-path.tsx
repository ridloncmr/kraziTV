import type { Ref } from "react";
import type { FolderStep } from "./use-catalog-browsing.js";

/**
 * The way from the media roots down to the open folder, each part above it
 * leading back to its level. It can take focus, because opening a folder
 * removes the row or part that had it.
 */
export function FolderPath({
  ref,
  steps,
  onOpen,
}: {
  ref: Ref<HTMLElement>;
  steps: readonly FolderStep[];
  /** Opens the folder these steps lead to; no steps is the media roots. */
  onOpen: (steps: readonly FolderStep[]) => void;
}) {
  const names = ["Media roots", ...steps.map((step) => step.name)];
  return (
    <nav ref={ref} tabIndex={-1} className="folder-path" aria-label="Folder">
      <ol>
        {names.map((name, depth) => (
          <li key={depth}>
            {depth === steps.length ? (
              <strong aria-current="location">{name}</strong>
            ) : (
              <button
                type="button"
                className="text-button"
                onClick={() => onOpen(steps.slice(0, depth))}
              >
                {name}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
