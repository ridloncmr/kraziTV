import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import type { CollectionConversion } from "../../http/contracts/collections.js";
import { useMutation, useResource } from "../../http/resources/use-resource.js";
import { clipsWillAirWords } from "../collection-words.js";

/**
 * Confirms converting an automatic collection to manual. The dialog owns its
 * request, so a refusal stays beside the confirmation instead of behind it.
 * It asks what converting would put on the air itself, since types and files
 * may have changed after its window opened, and cannot convert before it has
 * the answer: the owner must know first.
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
  const conversion = useResource<CollectionConversion>(`${path}/conversion`);
  const clipCount = conversion.data?.newlyAiringCount ?? 0;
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
        loading={conversion.loading || mutation.pending}
        error={mutation.error ?? conversion.error}
      />
      <div className="dialog-actions">
        <button
          disabled={!conversion.data || mutation.pending}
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
