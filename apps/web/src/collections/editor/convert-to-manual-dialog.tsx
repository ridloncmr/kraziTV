import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import type { CollectionStatus } from "../../http/contracts/collections.js";
import { useMutation, useResource } from "../../http/resources/use-resource.js";
import { clipsWillAirWords } from "../collection-words.js";

/**
 * Confirms converting an automatic collection to manual. The dialog owns its
 * request, so a refusal stays beside the confirmation instead of behind it.
 * It counts the collection's files for breaks itself, since types may have
 * changed after its window opened, and cannot convert before it has: the
 * owner must know first that converting puts them on the air.
 */
export function ConvertToManualDialog({
  path,
  name,
  converted,
  onClose,
}: {
  path: string;
  name: string;
  converted: () => void;
  onClose: () => void;
}) {
  const mutation = useMutation();
  const status = useResource<CollectionStatus>(`${path}/status`);
  const clipCount = status.data?.passedOverCount ?? 0;
  return (
    <WindowDialog
      title="Convert to manual"
      busy={mutation.pending}
      onClose={onClose}
    >
      <p>
        Convert <strong>{name}</strong> to a manual collection? It keeps its
        current members and their order, then changes only when you edit it:
        newly matching media no longer join, and its exclusions are cleared. It
        cannot become automatic again.
      </p>
      {clipCount > 0 && (
        <p>
          <strong>{clipsWillAirWords(clipCount)}</strong>
        </p>
      )}
      <RequestFeedback
        loading={status.loading || mutation.pending}
        error={mutation.error ?? status.error}
      />
      <div className="dialog-actions">
        <button
          disabled={!status.data || mutation.pending}
          onClick={() =>
            void mutation.run(`${path}/conversion`, "POST", undefined, () =>
              converted(),
            )
          }
        >
          Convert to manual collection
        </button>
        <button disabled={mutation.pending} onClick={onClose}>
          Cancel
        </button>
      </div>
    </WindowDialog>
  );
}
