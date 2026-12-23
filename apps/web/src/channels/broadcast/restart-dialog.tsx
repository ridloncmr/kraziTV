import { useEffect, useState } from "react";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import { resourcePath } from "../../http/api-client.js";
import { useMutation } from "../../http/resources/use-resource.js";
import { isCleanupFailure, useCleanupRetries } from "../use-cleanup-retries.js";

// Shown in the dialog and kept on the cleanup retry My Channels lists.
const STOP_FAILED_MESSAGE =
  "The channel could not be stopped, so viewers may keep the old picture.";

/**
 * Confirms a restart, which disconnects viewers so the next one to tune in
 * starts the channel with its saved broadcast profile. A stop that did not
 * finish can be tried again here, and becomes a cleanup retry on My Channels
 * that outlives this dialog.
 */
export function RestartDialog({
  channelId,
  onClose,
}: {
  channelId: string;
  onClose: () => void;
}) {
  const mutation = useMutation();
  const { remember, settle } = useCleanupRetries();
  const [done, setDone] = useState(false);
  const stopFailed = isCleanupFailure(mutation.error);
  useEffect(() => {
    if (stopFailed) {
      remember({
        id: channelId,
        operation: "restart",
        message: STOP_FAILED_MESSAGE,
      });
    }
  }, [stopFailed, channelId, remember]);
  /** Stops the broadcast; nobody watching is a success with nothing to stop. */
  const restart = () =>
    void mutation.run(
      `${resourcePath("channels", channelId)}/broadcast-restart`,
      "POST",
      undefined,
      () => {
        settle(channelId, "restart");
        setDone(true);
      },
    );
  return (
    <WindowDialog
      title="Restart channel"
      busy={mutation.pending}
      onClose={onClose}
    >
      {done ? (
        <>
          <p role="status">
            The channel starts with your saved settings the next time someone
            tunes in.
          </p>
          <div className="dialog-actions">
            <button type="button" onClick={onClose}>
              Close
            </button>
          </div>
        </>
      ) : (
        <>
          <p>Viewers watching now are disconnected and must tune in again.</p>
          {stopFailed && (
            <p role="alert">
              {STOP_FAILED_MESSAGE} Choose Restart to try again, or retry later
              from the notice at the top of My Channels.
            </p>
          )}
          <RequestFeedback
            loading={mutation.pending}
            error={stopFailed ? undefined : mutation.error}
          />
          <div className="dialog-actions">
            <button type="button" disabled={mutation.pending} onClick={restart}>
              Restart
            </button>
            <button type="button" disabled={mutation.pending} onClick={onClose}>
              Cancel
            </button>
          </div>
        </>
      )}
    </WindowDialog>
  );
}
