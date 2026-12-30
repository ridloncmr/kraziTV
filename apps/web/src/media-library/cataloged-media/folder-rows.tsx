import { FIND_BREAKS_LABEL } from "../../break-finder/find-breaks/find-breaks-words.js";
import { CLIP_TYPE_LABELS } from "../../clip-types/clip-type-label.js";
import { filesWords } from "../../controls/formatting/files-words.js";
import { RowMenu } from "../../controls/popups/row-menu.js";
import type { CatalogFolder } from "../../http/contracts/media.js";
import type { FolderStep } from "./use-catalog-browsing.js";

/**
 * One row for each folder, or media root, of a level, with how many files the
 * server counts at every level below it and its type when that is not show.
 * Its cells span the file rows' columns, so both kinds share a table and a
 * type reads in one column, where a file's stands in for its match. Its menu
 * acts on every file below the folder.
 */
export function FolderRows({
  folders,
  onOpen,
  onSetType,
  onFindBreaks,
}: {
  folders: readonly (CatalogFolder & FolderStep)[];
  onOpen: (folder: FolderStep) => void;
  onSetType: (folder: CatalogFolder & FolderStep) => void;
  onFindBreaks: (folder: FolderStep) => void;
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
            onClick={() => onOpen(folder)}
          >
            {folder.name}
          </button>
        </div>
      </td>
      <td colSpan={2}>{filesWords(folder.itemCount)}</td>
      <td>
        <div className="match-cell">
          <span>
            {folder.clipType !== "show" && CLIP_TYPE_LABELS[folder.clipType]}
          </span>
          {/* Says folder, since a media root's row above the list has a menu too. */}
          <RowMenu
            label={`Folder actions for ${folder.name}`}
            items={[
              {
                label: `${FIND_BREAKS_LABEL}…`,
                // Only a media root's row can hold none, before its first scan.
                disabled: folder.itemCount === 0,
                onSelect: () => onFindBreaks(folder),
              },
              {
                label: "What's in this folder…",
                onSelect: () => onSetType(folder),
              },
            ]}
          />
        </div>
      </td>
    </tr>
  ));
}
