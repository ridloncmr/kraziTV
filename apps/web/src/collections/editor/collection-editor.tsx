import { useEffect, useMemo, useState } from "react";
import { FindBreaksDialog } from "../../break-finder/find-breaks/find-breaks-dialog.js";
import {
  askedFilesWords,
  FIND_BREAKS_LABEL,
  SEE_BREAK_FINDER,
} from "../../break-finder/find-breaks/find-breaks-words.js";
import { useUnsavedReport } from "../../desktop/windows/use-unsaved-report.js";
import { BlockingSpecials } from "../../controls/dialogs/blocking-specials.js";
import { channelNumberIn } from "../../controls/formatting/channel-number.js";
import { displayDuration } from "../../controls/formatting/display-duration.js";
import { formText } from "../../controls/formatting/form-text.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import type { ProgramId } from "../../desktop/contracts.js";
import { resourcePath } from "../../http/api-client.js";
import { ApiError } from "../../http/api-error.js";
import type { Channel } from "../../http/contracts/channels.js";
import type {
  CollectionMember,
  CollectionStatus,
  MediaCollection,
} from "../../http/contracts/collections.js";
import { useMutation, useResource } from "../../http/resources/use-resource.js";
import {
  criterionBasis,
  MaintenanceReport,
} from "../automatic/automatic-status.js";
import { ChangeCriterionDialog } from "../automatic/change-criterion-dialog.js";
import type { DraftMember } from "../contracts.js";
import { canAirWords, itemCountWords } from "../collection-words.js";
import { AutomaticMembers } from "./automatic-members.js";
import { CatalogPicker } from "./catalog-picker.js";
import { ConvertToManualDialog } from "./convert-to-manual-dialog.js";
import { MemberList } from "./member-list.js";
import { appendMedia } from "./member-order.js";

/**
 * Draft order is form state; membership and schedulability become
 * authoritative only after API writes. An automatic collection shows its
 * criterion and members read-only, since only the server maintains them;
 * rename and delete stay available.
 */
export function CollectionEditor({
  collection,
  visible,
  changed,
  deleted,
  onDirtyChange,
  openProgram,
}: {
  collection: MediaCollection;
  visible: boolean;
  changed: () => void;
  deleted: () => void;
  onDirtyChange: (dirty: boolean) => void;
  /** Opens Media Library to fill an empty catalog, or My Channels to resolve a special blocking the delete. */
  openProgram: (id: ProgramId) => void;
}) {
  const path = resourcePath("media-collections", collection.id);
  const members = useResource<CollectionMember[]>(`${path}/items`, visible);
  const status = useResource<CollectionStatus>(`${path}/status`, visible);
  const mutation = useMutation();
  // `attempted` keeps an earlier rename or save error out of a newly opened confirmation.
  const [deleting, setDeleting] = useState<{ attempted: boolean }>();
  // Channel numbers name the specials a refused delete lists.
  const channels = useResource<Channel[]>(
    deleting?.attempted &&
      mutation.error instanceof ApiError &&
      mutation.error.code === "media_collection_in_use"
      ? "/channels"
      : null,
    visible,
  );
  const [converting, setConverting] = useState(false);
  const [changingCriterion, setChangingCriterion] = useState(false);
  const [findingBreaks, setFindingBreaks] = useState(false);
  // What the last rename or request for breaks did. A rename changes the title
  // too, but the form keeps the typed name, so the sentence says the save
  // landed. It is the editor's only outcome sentence, so any later write
  // retires it.
  const [outcome, setOutcome] = useState("");
  // Unsaved edits, or the order a save returned until the refetch replaces it,
  // so a save never flashes the old order back.
  const [local, setLocal] = useState<{
    members: DraftMember[];
    dirty: boolean;
  }>();
  useEffect(() => {
    setLocal((current) => (current?.dirty ? current : undefined));
  }, [members.data]);
  const dirty = local?.dirty ?? false;
  useUnsavedReport(dirty, onDirtyChange);
  const saved: readonly DraftMember[] = members.data ?? [];
  const draft = local?.members ?? saved;
  const memberIds = useMemo(
    () => new Set(draft.map((item) => item.mediaItemId)),
    [draft],
  );
  const runtimeMs = draft.reduce(
    (sum, item) => sum + (item.durationMs ?? 0),
    0,
  );

  /**
   * Starts one of the editor's own writes. The outcome sentence goes first,
   * so at most one outcome, this write's error or a new confirmation, shows
   * at a time.
   */
  function write<T>(
    path: string,
    method: string,
    body?: unknown,
    onSuccess?: (value: T) => void,
  ) {
    setOutcome("");
    void mutation.run(path, method, body, onSuccess);
  }

  /**
   * Retires what the last write did or why it failed, before a child dialog or
   * the exclusions report an outcome of their own.
   */
  function retireOutcome() {
    setOutcome("");
    mutation.clearError();
  }

  /**
   * Every pane edit replaces the whole draft, which marks it unsaved. Edits
   * apply to the draft current when they land, so an addition that waited on
   * a request never overwrites edits made while it was pending.
   */
  function edit(change: (current: readonly DraftMember[]) => DraftMember[]) {
    setLocal((current) => ({
      members: change(current?.members ?? saved),
      dirty: true,
    }));
  }

  return (
    <>
      {/* An open confirmation reports its own request, so the editor does not repeat it. */}
      <RequestFeedback
        loading={
          members.loading || status.loading || (!deleting && mutation.pending)
        }
        error={
          (deleting ? undefined : mutation.error) ??
          members.error ??
          status.error
        }
        message={deleting ? undefined : outcome}
      />
      <form
        className="inline-form"
        onSubmit={(event) => {
          event.preventDefault();
          const name = formText(new FormData(event.currentTarget), "name");
          write(path, "PATCH", { name }, () => {
            setOutcome(`Renamed to ${name}.`);
            changed();
          });
        }}
      >
        <label>
          Name
          <input
            name="name"
            defaultValue={collection.name}
            required
            disabled={mutation.pending}
          />
        </label>
        <button disabled={mutation.pending} type="submit">
          Rename
        </button>
        <button
          disabled={mutation.pending}
          type="button"
          onClick={() => setDeleting({ attempted: false })}
        >
          Delete collection
        </button>
        {/* The server checks the saved members, which a draft may differ from. */}
        <button
          disabled={dirty || mutation.pending}
          title={dirty ? "Save or discard your changes first" : undefined}
          type="button"
          onClick={() => {
            retireOutcome();
            setFindingBreaks(true);
          }}
        >
          {FIND_BREAKS_LABEL}…
        </button>
        {collection.maintenanceMode === "automatic" && (
          <>
            {/* The picker lists no folder, so a folder collection keeps its own. */}
            {collection.criterion?.kind !== "folder" && (
              <button
                disabled={mutation.pending}
                type="button"
                onClick={() => {
                  retireOutcome();
                  setChangingCriterion(true);
                }}
              >
                Change criterion…
              </button>
            )}
            <button
              disabled={mutation.pending}
              type="button"
              onClick={() => {
                retireOutcome();
                setConverting(true);
              }}
            >
              Convert to manual…
            </button>
          </>
        )}
      </form>
      {findingBreaks && (
        <FindBreaksDialog
          files={{ kind: "collection", mediaCollectionId: collection.id }}
          name={collection.name}
          onAsked={(fileCount) => {
            setFindingBreaks(false);
            setOutcome(`${askedFilesWords(fileCount)} ${SEE_BREAK_FINDER}`);
          }}
          onClose={() => setFindingBreaks(false)}
        />
      )}
      {changingCriterion && (
        <ChangeCriterionDialog
          path={path}
          collection={collection}
          changed={() => {
            setChangingCriterion(false);
            members.refresh();
            status.refresh();
            changed();
          }}
          onClose={() => setChangingCriterion(false)}
        />
      )}
      {converting && (
        <ConvertToManualDialog
          path={path}
          name={collection.name}
          converted={() => {
            setConverting(false);
            members.refresh();
            status.refresh();
            changed();
          }}
          onClose={() => setConverting(false)}
        />
      )}
      {deleting && (
        <WindowDialog
          title="Delete collection"
          busy={mutation.pending}
          onClose={() => setDeleting(undefined)}
        >
          <p>
            Delete collection <strong>{collection.name}</strong>? Its media stay
            in the catalog. It also leaves the Breaks tab of every channel that
            has it there. A collection a channel programs from cannot be
            deleted.
          </p>
          <RequestFeedback
            loading={mutation.pending}
            error={deleting.attempted ? mutation.error : undefined}
          />
          <BlockingSpecials
            error={deleting.attempted ? mutation.error : undefined}
            channelNumber={(id) => channelNumberIn(channels.data, id)}
            onOpenChannels={() => openProgram("channels")}
          />
          <div className="dialog-actions">
            <button
              disabled={mutation.pending}
              onClick={() => {
                setDeleting({ attempted: true });
                write(path, "DELETE", undefined, deleted);
              }}
            >
              Delete collection permanently
            </button>
            <button
              disabled={mutation.pending}
              onClick={() => setDeleting(undefined)}
            >
              Cancel
            </button>
          </div>
        </WindowDialog>
      )}
      {status.data && (
        <p className="info-strip">
          {canAirWords(status.data, collection.maintenanceMode)}
        </p>
      )}
      {collection.maintenanceMode === "automatic" ? (
        <>
          <p className="info-strip">
            <strong>{criterionBasis(collection)}</strong> · Keeps every matching
            cataloged item in its default order as your catalog changes.
          </p>
          <MaintenanceReport collection={collection} />
          <p className="secondary">
            To add media or change the order, convert this collection to manual.
          </p>
          {members.data && (
            <AutomaticMembers
              path={path}
              members={members.data}
              visible={visible}
              writing={retireOutcome}
              changed={() => {
                members.refresh();
                status.refresh();
                changed();
              }}
            />
          )}
        </>
      ) : (
        <>
          <div className="save-bar">
            <span>
              {itemCountWords(draft.length)} · {displayDuration(runtimeMs)}{" "}
              total
              {dirty && <strong> · Unsaved changes</strong>}
            </span>
            <div className="row-actions">
              <button
                disabled={!dirty || mutation.pending}
                onClick={() => setLocal(undefined)}
              >
                Discard changes
              </button>
              <button
                disabled={!dirty || mutation.pending}
                onClick={() => {
                  write<CollectionMember[]>(
                    `${path}/items`,
                    "PUT",
                    { mediaItemIds: draft.map((item) => item.mediaItemId) },
                    (saved) => {
                      setLocal({ members: saved, dirty: false });
                      members.refresh();
                      status.refresh();
                    },
                  );
                }}
              >
                Save changes
              </button>
            </div>
          </div>
          <fieldset
            className="collection-panes"
            disabled={mutation.pending || !members.data}
          >
            <CatalogPicker
              collectionName={collection.name}
              memberIds={memberIds}
              visible={visible}
              onAdd={(media) => edit((current) => appendMedia(current, media))}
              openProgram={openProgram}
            />
            <MemberList members={draft} onChange={(next) => edit(() => next)} />
          </fieldset>
        </>
      )}
    </>
  );
}
