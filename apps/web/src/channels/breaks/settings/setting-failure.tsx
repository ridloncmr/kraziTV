import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import type { BreakSettings } from "../../../http/contracts/break-settings.js";
import { CHECK_THE_SETTINGS } from "../breaks-words.js";
import type { BreakSettingsForm } from "./use-break-settings.js";

/**
 * Why the last save failed, for under each field whose choice it lost, since
 * the end of the group, or another field, can be out of sight of it.
 */
export function SettingFailure({
  of: settings,
  failure,
}: {
  /** What the field above sets. */
  of: readonly (keyof BreakSettings)[];
  failure: BreakSettingsForm["failure"];
}) {
  return failure && settings.some((setting) => setting in failure.changes) ? (
    <RequestFeedback error={failure.error} message={CHECK_THE_SETTINGS} />
  ) : null;
}
