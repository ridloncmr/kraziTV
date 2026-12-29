import { useRef, useState } from "react";
import {
  askedFilesWords,
  FIND_BREAKS_LABEL,
  SEE_BREAK_FINDER,
} from "../break-finder/find-breaks/find-breaks-words.js";
import { ClipTypeBadge } from "../clip-types/clip-type-badge.js";
import { displayTime } from "../controls/formatting/display-time.js";
import { RequestFeedback } from "../controls/dialogs/request-feedback.js";
import { RowMenu } from "../controls/popups/row-menu.js";
import type { ProgramId, ProgramTask } from "../desktop/contracts.js";
import { resourcePath } from "../http/api-client.js";
import type { MediaRoot } from "../http/contracts/media.js";
import type {
  RetryScope,
  ReviewStep,
  TmdbKeyStatus,
} from "../http/contracts/metadata.js";
import { useRefreshScope } from "../http/resources/refresh-scope.js";
import { useMutation, useResource } from "../http/resources/use-resource.js";
import { CatalogedMedia } from "./cataloged-media/cataloged-media.js";
import { useCatalogBrowsing } from "./cataloged-media/use-catalog-browsing.js";
import {
  MediaLibraryDialogs,
  type MediaLibraryDialog,
} from "./media-library-dialogs.js";
import { RootMatches } from "./media-roots/root-matches.js";
import { RootNewFiles } from "./media-roots/root-new-files.js";
import { ScanProgressDialog } from "./scan-progress/scan-progress-dialog.js";
import { useReturnToRoot } from "./scan-progress/use-return-to-root.js";
import { useScanJob } from "./scan-progress/use-scan-job.js";

/**
 * Configures discovery locations, starts background scans, displays catalog
 * facts and each item's content metadata, and removes roots or selected
 * items. A scan's progress, a removal's outcome, and an item's match state
 * come from the server, never assumed here.
 */
export function MediaLibraryApp({
  visible,
  openProgram,
  onMediaRootsChanged,
}: {
  visible: boolean;
  /**
   * Opens another program: Account Settings on Set up TMDB from the intro, or
   * My Channels, where a special blocking a removal is resolved.
   */
  openProgram: (id: ProgramId, task?: ProgramTask) => void;
  /**
   * Tells the shell a scan or lookup started, files were deleted, or a root
   * was enabled or disabled, so its tray follows the job and the files still
   * waiting.
   */
  onMediaRootsChanged: () => void;
}) {
  const roots = useResource<MediaRoot[]>("/media-roots", visible);
  // Whether a TMDB key is set, read as the tray reminder reads it; a failed
  // read only hides the Set up TMDB link and leaves Look up on TMDB off.
  const tmdbKey = useResource<TmdbKeyStatus>("/metadata/tmdb-key", visible);
  const browsing = useCatalogBrowsing(visible);
  // Counts the Review matches steps; a failed read only hides the button.
  const review = useResource<{ steps: ReviewStep[] }>(
    "/metadata/match-reviews",
    visible,
  );
  // Working this out reads the whole catalog, so it is read on open and by
  // refresh(), never on a timer; a failed read only disables the button.
  const suggestions = useResource<{ total: number }>(
    "/media-items/clip-type-suggestions/count",
    visible,
  );
  const mutation = useMutation();
  // Refresh reloads open dialogs too, not just the lists.
  const { refresh: refreshWindow } = useRefreshScope();
  const scan = useScanJob(roots.data, onMediaRootsChanged);
  // Which request the feedback reports, so an earlier root write's success
  // never reads as the result of a scan start.
  const [lastRequest, setLastRequest] = useState<"root" | "scan" | "dialog">(
    "root",
  );
  // The sentence a finished root toggle, removal, type change, or request for breaks leaves;
  // sheets apply silently, but these change what the lists below will show.
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<MediaLibraryDialog>({ kind: "none" });
  const rootList = useRef<HTMLFieldSetElement>(null);
  useReturnToRoot(rootList, scan.followed, roots.data, dialog.kind !== "none");
  // Selection is transient desktop shell state; it survives paging, search, and opening folders.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  /**
   * Starts a root's scan, from its row, its menu, or the add dialog, and
   * follows it in the progress dialog. Every file is read unless `kind` says
   * only the new and changed ones.
   */
  function startScan(
    root: Pick<MediaRoot, "id" | "path">,
    kind: "scan" | "new_files" = "scan",
  ) {
    setLastRequest("scan");
    void scan.start(root, kind);
  }
  /** Looks up an item, its folder, or a root's outstanding files (never looked up or failed) on TMDB, followed like a scan. */
  function retryLookups(scope: RetryScope) {
    setLastRequest("scan");
    void scan.retry(scope);
  }
  /** Reports what a dialog's write did, and reloads the lists and the tray, whose counts it can change. */
  function filesChanged(feedback: string) {
    setLastRequest("dialog");
    setNotice(feedback);
    refresh();
    onMediaRootsChanged();
  }
  /** Reports a removal, or a type set on the chosen files, and clears the selection so the next batch starts empty. */
  function selectionDone(feedback: string) {
    setChosen(new Set());
    filesChanged(feedback);
  }
  /** Reports how many files are to be checked for breaks, which changes nothing the lists show. */
  function breaksAsked(fileCount: number) {
    setLastRequest("dialog");
    setNotice(`${askedFilesWords(fileCount)} ${SEE_BREAK_FINDER}`);
  }
  /** Enables or disables a root, then says what that means for its files. */
  function toggleRoot(root: MediaRoot) {
    setLastRequest("root");
    setNotice("");
    void mutation.run(
      resourcePath("media-roots", root.id),
      "PATCH",
      { enabled: !root.enabled },
      () => {
        setNotice(
          root.enabled
            ? `Disabled ${root.path}. Its files stay in the catalog; scans and refreshes skip it.`
            : `Enabled ${root.path}. Scans and refreshes include it again.`,
        );
        refresh();
        onMediaRootsChanged();
      },
    );
  }
  /** Refreshes projections after a write without guessing new catalog availability. */
  function refresh() {
    roots.refresh();
    browsing.refresh();
    review.refresh();
    suggestions.refresh();
  }
  return (
    <div className="program-page">
      <div className="program-toolbar">
        <div className="row-actions">
          <button onClick={() => setDialog({ kind: "add" })}>
            Add media root…
          </button>
          <button onClick={refreshWindow}>Refresh</button>
        </div>
      </div>
      <p className="program-intro">
        Tell kraziTV where your media lives, then scan it into the catalog.
        {tmdbKey.data?.configured === false && (
          <>
            {" "}
            Without TMDB, titles come from file names only.{" "}
            <button
              type="button"
              onClick={() => openProgram("account", "set-up-tmdb")}
            >
              Set up TMDB…
            </button>
          </>
        )}
      </p>
      <RequestFeedback
        loading={roots.loading || mutation.pending || scan.starting}
        error={
          (lastRequest === "scan"
            ? scan.error
            : lastRequest === "root"
              ? mutation.error
              : undefined) ??
          roots.error ??
          browsing.error
        }
        message={lastRequest === "scan" ? undefined : notice}
      />
      <fieldset
        ref={rootList}
        tabIndex={-1}
        disabled={mutation.pending || scan.starting}
      >
        <legend>Media roots</legend>
        {roots.data?.length === 0 && (
          <div className="empty-state">
            <p>
              No media roots yet. Add a path on the kraziTV server to get
              started.
            </p>
            <button onClick={() => setDialog({ kind: "add" })}>
              Add a media root…
            </button>
          </div>
        )}
        {roots.data && roots.data.length > 0 && (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Server path</th>
                  <th>Last scan</th>
                  <th>Matches</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {roots.data.map((root) => (
                  <tr key={root.id} data-media-root={root.id}>
                    <td className="path-cell">
                      {root.path}
                      <ClipTypeBadge clipType={root.clipType} />
                      {!root.enabled && (
                        <span className="row-badge">Disabled</span>
                      )}
                    </td>
                    <td>
                      {root.lastScannedAt === null
                        ? "Not yet scanned"
                        : displayTime(root.lastScannedAt)}
                      <RootNewFiles waiting={root.newFiles} />
                    </td>
                    <td className="root-matches">
                      <RootMatches
                        counts={root.matchCounts}
                        scanned={root.lastScannedAt !== null}
                      />
                    </td>
                    <td>
                      <div className="root-actions">
                        {/* A root never scanned raises Scan beside the menu, so the first run finds it. */}
                        {root.lastScannedAt === null && (
                          <button
                            aria-label={`Scan ${root.path}`}
                            disabled={!root.enabled}
                            onClick={() => startScan(root)}
                          >
                            Scan
                          </button>
                        )}
                        <RowMenu
                          label={`Actions for ${root.path}`}
                          items={[
                            {
                              label: root.enabled ? "Disable" : "Enable",
                              onSelect: () => toggleRoot(root),
                            },
                            {
                              label: "Scan",
                              disabled: !root.enabled,
                              onSelect: () => startScan(root),
                            },
                            // Offered with nothing waiting too, so it works
                            // with the daily look off. A first scan reads
                            // every file, so only Scan offers that.
                            ...(root.enabled && root.lastScannedAt !== null
                              ? [
                                  {
                                    label: "Scan new files",
                                    onSelect: () =>
                                      startScan(root, "new_files"),
                                  },
                                ]
                              : []),
                            {
                              // Offered only when the server would start a
                              // job that looks something up; a key unknown
                              // because its read failed counts as unset.
                              label: "Look up on TMDB",
                              disabled:
                                !root.enabled ||
                                tmdbKey.data?.configured !== true ||
                                root.matchCounts.notLookedUp +
                                  root.matchCounts.failedLookups ===
                                  0,
                              onSelect: () =>
                                retryLookups({
                                  scope: "outstanding",
                                  mediaRootId: root.id,
                                }),
                            },
                            {
                              label: `${FIND_BREAKS_LABEL}…`,
                              disabled: root.matchCounts.items === 0,
                              onSelect: () =>
                                setDialog({
                                  kind: "breaks",
                                  files: {
                                    kind: "media_root",
                                    mediaRootId: root.id,
                                  },
                                  path: root.path,
                                }),
                            },
                            {
                              label: "What's in this folder…",
                              onSelect: () =>
                                setDialog({
                                  kind: "type",
                                  subject: {
                                    kind: "folder",
                                    mediaRootId: root.id,
                                    path: root.path,
                                    itemCount: root.matchCounts.items,
                                    clipType: root.clipType,
                                  },
                                }),
                            },
                            {
                              label: "Delete…",
                              onSelect: () =>
                                setDialog({
                                  kind: "remove",
                                  subject: { kind: "root", root },
                                }),
                            },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </fieldset>
      <CatalogedMedia
        browsing={browsing}
        roots={roots.data}
        chosen={chosen}
        onChosen={setChosen}
        reviewCount={review.data?.steps.length ?? 0}
        suggestionCount={suggestions.data?.total ?? 0}
        onDialog={setDialog}
      />
      <MediaLibraryDialogs
        dialog={dialog}
        visible={visible}
        onDialog={setDialog}
        filter={browsing.filter}
        roots={roots.data}
        onFilter={browsing.setFilter}
        onScan={startScan}
        onRetry={retryLookups}
        onRemoved={selectionDone}
        onFolderTypeSet={filesChanged}
        onFileTypesSet={selectionDone}
        onSuggestionsAnswered={filesChanged}
        onBreaksAsked={breaksAsked}
        onOpenChannels={() => openProgram("channels")}
        refresh={refresh}
      />
      {scan.followed && (
        <ScanProgressDialog
          key={scan.followed.status.id}
          job={scan.followed}
          visible={visible}
          onAcknowledge={() => {
            scan.acknowledge();
            refresh();
          }}
          onReview={() => {
            scan.acknowledge();
            refresh();
            setDialog({ kind: "review" });
          }}
        />
      )}
    </div>
  );
}
