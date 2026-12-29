import { RequestFeedback } from "../controls/dialogs/request-feedback.js";
import type { BreakScanStatus } from "../http/contracts/break-scan.js";
import { useResource } from "../http/resources/use-resource.js";
import { FileLists } from "./lists/file-lists.js";
import { ProgressOverview } from "./overview/progress-overview.js";

/**
 * Break Finder: shows how finding breaks is going and every file by what is
 * happening to it, pauses the work, and asks for single files. The work is
 * the server's, so closing the window changes nothing. A failed read keeps
 * what was last known on screen beside its error, and the next one tries again.
 */
export function BreakFinderApp({
  visible,
  onPauseChanged,
}: {
  /** False while the window is minimized or the page hidden, which stops polling. */
  visible: boolean;
  /** Lets the tray follow a pause or resume, also once this window has closed. */
  onPauseChanged?: () => void;
}) {
  const status = useResource<BreakScanStatus>("/break-scan", visible, 1_000);
  return (
    <div className="program-page">
      <RequestFeedback
        // Later reads come every second, and each would flash the word, also
        // while none has succeeded yet.
        loading={
          status.loading &&
          status.data === undefined &&
          status.error === undefined
        }
        error={status.error}
      />
      {status.data && (
        <>
          <ProgressOverview
            status={status.data}
            onChanged={() => {
              status.refresh();
              onPauseChanged?.();
            }}
          />
          <FileLists
            status={status.data}
            isStatusFailing={status.error !== undefined}
            visible={visible}
            onChanged={status.refresh}
          />
        </>
      )}
    </div>
  );
}
