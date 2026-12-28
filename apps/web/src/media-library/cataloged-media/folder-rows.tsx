import { displayCount } from "../../controls/formatting/display-count.js";
import type { CatalogFolder } from "../../http/contracts/media.js";
import type { FolderStep } from "./use-catalog-browsing.js";

/**
 * One row for each folder, or media root, of a level, with how many files the
 * server counts at every level below it. Its cells span the file rows'
 * columns, so both kinds share a table.
 */
export function FolderRows({
  folders,
  onOpen,
}: {
  folders: readonly (CatalogFolder & FolderStep)[];
  onOpen: (folder: FolderStep) => void;
}) {
  return folders.map((folder) => (
    <tr key={`${folder.mediaRootId} ${folder.path}`}>
      <td colSpan={2}>
        <div className="folder-name">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M1.5 3.5h4.5l1.5 2h7v8h-13z"
              fill="#f2c95c"
              stroke="#a77423"
            />
          </svg>
          <button
            type="button"
            className="text-button"
            // The second click of a double-click lands on the level the first
            // one opened, and must not open a folder there too.
            onClick={(event) => {
              if (event.detail < 2) onOpen(folder);
            }}
          >
            {folder.name}
          </button>
        </div>
      </td>
      <td colSpan={3}>
        {displayCount(folder.itemCount)}{" "}
        {folder.itemCount === 1 ? "file" : "files"}
      </td>
    </tr>
  ));
}
