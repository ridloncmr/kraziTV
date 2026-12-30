import { useRef, useState } from "react";
import { RequestFeedback } from "../controls/dialogs/request-feedback.js";
import { displayDuration } from "../controls/formatting/display-duration.js";
import { fileName } from "../controls/formatting/file-name.js";
import { Pager, scrollToListStart } from "../controls/pager/pager.js";
import type { ProgramId } from "../desktop/contracts.js";
import type {
  CatalogFolder,
  MediaFolderRef,
  MediaRoot,
} from "../http/contracts/media.js";
import { useResource } from "../http/resources/use-resource.js";
import { useMediaItemPage } from "../media-search/use-media-item-page.js";
import { emptyFolderOf, emptyFolderWords } from "./empty-folder.js";
import { FolderPath } from "./folder-path.js";
import { FolderRows } from "./folder-rows.js";
import type { FolderStep } from "./folder-step.js";
import { useStrayClickGuard } from "./use-stray-click-guard.js";

const PAGE_SIZE = 25;

/** A folder the owner picked, with the names on the way to it, its media root's path first and its own last. */
export interface PickedFolder extends CatalogFolder, MediaFolderRef {
  trail: readonly string[];
}

/**
 * Goes from the media roots down one level at a time, for a picker that makes
 * a collection of a folder. Each row has a button to pick its folder; the
 * files in an open folder are listed so the owner can tell what it holds, but
 * cannot be picked here. When there is no media root yet, it opens Media
 * Library.
 */
export function FolderPicker({
  visible,
  onPick,
  openProgram,
}: {
  visible: boolean;
  onPick: (folder: PickedFolder) => void;
  /** Opens another program, which here is Media Library. */
  openProgram: (id: ProgramId) => void;
}) {
  const [steps, setSteps] = useState<readonly FolderStep[]>([]);
  const folder = steps.at(-1);
  const roots = useResource<MediaRoot[]>("/media-roots", visible);
  const level = useMediaItemPage(
    "",
    PAGE_SIZE,
    visible && folder !== undefined,
    { folder },
  );
  const list = useRef<HTMLDivElement>(null);
  const path = useRef<HTMLElement>(null);
  // The level before stays on screen while the next is read, but never one
  // from another media root, nor once the read has failed.
  const isShown =
    level.current ||
    (level.error === undefined &&
      level.dataFolder?.mediaRootId === folder?.mediaRootId);
  const page = folder && isShown ? level.data : undefined;
  const folders = folder
    ? (page?.folders ?? []).map((below) => ({
        ...below,
        mediaRootId: folder.mediaRootId,
      }))
    : (roots.data ?? []).map((root) => ({
        mediaRootId: root.id,
        name: root.path,
        path: root.path,
        itemCount: root.matchCounts.items,
        clipType: root.clipType,
      }));
  const items = page?.items ?? [];
  // Rows of a level being replaced can be read, but not acted on.
  const isReplaced = folder !== undefined && !level.current;
  const dropStrayClick = useStrayClickGuard(page);
  const empty = folder && emptyFolderOf(level.error);
  /** Shows another level from its first row, keeping focus in the picker. */
  function open(next: readonly FolderStep[]) {
    if (list.current && path.current)
      scrollToListStart(list.current, path.current);
    path.current?.focus({ preventScroll: true });
    setSteps(next);
  }
  return (
    <div>
      <FolderPath ref={path} steps={steps} onOpen={open} />
      {page && (
        <Pager
          offset={level.offset}
          limit={PAGE_SIZE}
          total={page.total}
          list={list}
          onChange={level.setOffset}
        />
      )}
      {empty && (
        <p className="secondary">{emptyFolderWords(empty, steps.length)}</p>
      )}
      {!folder && roots.data?.length === 0 && (
        <p className="secondary">
          There are no media roots yet.{" "}
          <button type="button" onClick={() => openProgram("media")}>
            Open Media Library
          </button>
        </p>
      )}
      {folders.length + items.length > 0 && (
        <div
          ref={list}
          className="table-scroll folder-picker-list"
          aria-busy={isReplaced}
          onClickCapture={dropStrayClick}
        >
          <table aria-label="Folders">
            <tbody>
              <FolderRows
                folders={folders}
                onOpen={({ mediaRootId, name, path }) => {
                  if (!isReplaced)
                    open([...steps, { mediaRootId, name, path }]);
                }}
                actions={(picked) => (
                  <button
                    type="button"
                    aria-label={`Make a collection from ${picked.name}`}
                    // Only a media root can hold no file, before its first scan.
                    disabled={isReplaced || picked.itemCount === 0}
                    onClick={() =>
                      onPick({
                        ...picked,
                        trail: [...steps, picked].map(({ name }) => name),
                      })
                    }
                  >
                    Make a collection…
                  </button>
                )}
              />
              {items.map((item) => (
                <tr key={item.id}>
                  <td colSpan={4}>
                    {item.title}
                    <small className="secondary path-cell">
                      {" "}
                      {fileName(item.path)}
                    </small>
                  </td>
                  <td>{displayDuration(item.durationMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <RequestFeedback
        loading={folder ? level.loading : roots.loading}
        error={folder ? (empty ? undefined : level.error) : roots.error}
      />
    </div>
  );
}
