import { useRef, useState } from "react";
import { displayCount } from "../controls/formatting/display-count.js";
import { displayDuration } from "../controls/formatting/display-duration.js";
import { fileName } from "../controls/formatting/file-name.js";
import { displayTime } from "../controls/formatting/display-time.js";
import { withIds } from "../controls/selection/id-selection.js";
import { Pager } from "../controls/pager/pager.js";
import { RequestFeedback } from "../controls/dialogs/request-feedback.js";
import { RowMenu } from "../controls/popups/row-menu.js";
import { useRangeToggle } from "../controls/selection/use-range-toggle.js";
import type { ProgramId, ProgramTask } from "../desktop/contracts.js";
import { resourcePath } from "../http/api-client.js";
import type { MediaFilter, MediaRoot } from "../http/contracts/media.js";
import type {
  RetryScope,
  ReviewStep,
  TmdbKeyStatus,
} from "../http/contracts/metadata.js";
import { useRefreshScope } from "../http/resources/refresh-scope.js";
import { useMutation, useResource } from "../http/resources/use-resource.js";
import { useMediaItemPage } from "../media-search/use-media-item-page.js";
import { AVAILABILITY_LABELS } from "../media-availability/availability-label.js";
import { keysInUse } from "../catalog-filter/catalog-filter-dialog.js";
import { matchStateLabel } from "./content-metadata/match-state-label.js";
import {
  MediaLibraryDialogs,
  type MediaLibraryDialog,
} from "./media-library-dialogs.js";
import { RootMatches } from "./media-roots/root-matches.js";
import { RootNewFiles } from "./media-roots/root-new-files.js";
import { ScanProgressDialog } from "./scan-progress/scan-progress-dialog.js";
import { useReturnToRoot } from "./scan-progress/use-return-to-root.js";
import { useScanJob } from "./scan-progress/use-scan-job.js";

const PAGE_SIZE = 50;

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
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<MediaFilter>({});
  const media = useMediaItemPage(search, PAGE_SIZE, visible, { filter });
  const filtersInUse = keysInUse(filter);
  const list = useRef<HTMLDivElement>(null);
  // Counts the Review matches steps; a failed read only hides the button.
  const review = useResource<{ steps: ReviewStep[] }>(
    "/metadata/match-reviews",
    visible,
  );
  const reviewCount = review.data?.steps.length ?? 0;
  const mutation = useMutation();
  // Refresh reloads open dialogs too, not just the lists.
  const { refresh: refreshWindow } = useRefreshScope();
  const scan = useScanJob(roots.data, onMediaRootsChanged);
  // Which request the feedback reports, so an earlier root write's success
  // never reads as the result of a scan start.
  const [lastRequest, setLastRequest] = useState<"root" | "scan" | "removal">(
    "root",
  );
  // The sentence a finished root toggle or removal leaves; sheets apply
  // silently, but these change what the lists below will show.
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<MediaLibraryDialog>({ kind: "none" });
  const rootList = useRef<HTMLFieldSetElement>(null);
  useReturnToRoot(rootList, scan.followed, roots.data, dialog.kind !== "none");
  // Selection is transient desktop shell state; it survives paging and search.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const range = useRangeToggle(
    media.data?.items.map((item) => item.id) ?? [],
    (id) => chosen.has(id),
    choose,
  );
  /** Chooses or releases catalog rows for removal. */
  function choose(ids: string[], on: boolean) {
    setChosen(withIds(chosen, ids, on));
  }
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
  /** Reports a finished removal and releases the selection it removed. */
  function removed(feedback: string) {
    setLastRequest("removal");
    setNotice(feedback);
    setChosen(new Set());
    refresh();
    onMediaRootsChanged();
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
    media.refresh();
    review.refresh();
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
          (lastRequest === "scan" ? scan.error : mutation.error) ??
          roots.error ??
          media.error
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
      <div className="sticky-list-header">
        <h2>
          Cataloged media{" "}
          <small>({displayCount(media.data?.total ?? 0)})</small>
        </h2>
        <label className="search-field">
          Find media
          <input
            type="search"
            value={search}
            placeholder="Title or path"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <div className="list-toolbar">
          <div
            className="row-actions filter-actions"
            role="group"
            aria-label="Matches"
          >
            <button onClick={() => setDialog({ kind: "filter" })}>
              {filtersInUse > 0 ? `Filter (${filtersInUse})…` : "Filter…"}
            </button>
            <button
              disabled={reviewCount === 0}
              onClick={() => setDialog({ kind: "review" })}
            >
              Review matches ({reviewCount})
            </button>
          </div>
          {media.data && (
            <Pager
              offset={media.offset}
              limit={PAGE_SIZE}
              total={media.data.total}
              list={list}
              onChange={media.setOffset}
            />
          )}
          <div className="row-actions" role="group" aria-label="Selected media">
            <button
              disabled={chosen.size === 0}
              onClick={() =>
                setDialog({
                  kind: "remove",
                  subject: { kind: "items", mediaItemIds: [...chosen] },
                })
              }
            >
              Delete…
            </button>
            <button
              disabled={chosen.size === 0}
              onClick={() => setChosen(new Set())}
            >
              Clear selection
            </button>
          </div>
        </div>
      </div>
      {media.data?.total === 0 && (
        <p className="empty-state">
          {search.trim()
            ? "No cataloged media matches this search."
            : filtersInUse > 0
              ? "No cataloged media matches these filters."
              : "The catalog is empty. Scan an enabled media root to discover media."}
        </p>
      )}
      {media.data && media.data.items.length > 0 && (
        <div ref={list} className="table-scroll" aria-busy={media.loading}>
          <table>
            <thead>
              <tr>
                <th>Select</th>
                <th>Title / path</th>
                <th>Availability</th>
                <th>Duration</th>
                <th>Match</th>
              </tr>
            </thead>
            <tbody>
              {media.data.items.map((item) => (
                <tr
                  key={item.id}
                  className={`clickable-row${chosen.has(item.id) ? " selected-row" : ""}`}
                  {...range.row(item.id)}
                >
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${item.title}`}
                      checked={chosen.has(item.id)}
                      onChange={range.checkbox(item.id)}
                    />
                  </td>
                  <td>
                    {item.title}
                    {/* The file alone; Details shows the whole path, and why a file could not be read. */}
                    <small className="secondary path-cell">
                      {fileName(item.path)}
                    </small>
                  </td>
                  <td>{AVAILABILITY_LABELS[item.status]}</td>
                  <td>{displayDuration(item.durationMs)}</td>
                  <td>
                    <div className="match-cell">
                      <span>{matchStateLabel(item.metadata)}</span>
                      <button
                        aria-label={`Details for ${item.title}`}
                        onClick={() => setDialog({ kind: "details", item })}
                      >
                        Details…
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <MediaLibraryDialogs
        dialog={dialog}
        onDialog={setDialog}
        filter={filter}
        roots={roots.data}
        onFilter={setFilter}
        onScan={startScan}
        onRetry={retryLookups}
        onRemoved={removed}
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
