import { useState } from "react";
import { CheckboxOption } from "../controls/checkbox-option/checkbox-option.js";
import { RequestFeedback } from "../controls/dialogs/request-feedback.js";
import type { QuickLookReport } from "../http/contracts/quick-look.js";
import { useResource } from "../http/resources/use-resource.js";
import { QUICK_LOOK_PATH } from "../quick-look/use-quick-look-follow.js";
import { AccountTaskForm } from "./account-task-form.js";
import { useAccountTask } from "./use-account-task.js";

/**
 * Account Settings' **Look for new files** task: whether kraziTV looks every
 * day. The save outlives the window, because the shell must hear of it to
 * drop or follow what a look found. A look already running is not mentioned:
 * it can last minutes and holds up nothing here.
 */
export function LookForFilesView({
  visible,
  onSaved,
  onCancel,
}: {
  /** False while the window is minimized, which pauses reading the setting. */
  visible: boolean;
  /** Runs even after this window closed, with what the server answered. */
  onSaved: (report: QuickLookReport) => void;
  onCancel: () => void;
}) {
  const setting = useResource<QuickLookReport>(QUICK_LOOK_PATH, visible);
  // The owner's tick, once they changed it; until then the saved one shows.
  const [picked, setPicked] = useState<boolean>();
  const enabled = picked ?? setting.data?.enabled;
  const task = useAccountTask(
    QUICK_LOOK_PATH,
    "PUT",
    () => ({ body: { enabled } }),
    onSaved,
    { outlivesClose: true },
  );
  return (
    <AccountTaskForm
      title="Look for new files"
      submitLabel="Save"
      task={task}
      submitDisabled={enabled === undefined}
      onCancel={onCancel}
    >
      {enabled !== undefined && (
        <CheckboxOption
          label="Look for new files every day"
          description="A look wakes sleeping drives, so turn this off to let yours sleep."
          checked={enabled}
          onChange={setPicked}
        />
      )}
      <RequestFeedback
        loading={enabled === undefined && setting.loading}
        error={setting.error}
      />
    </AccountTaskForm>
  );
}
