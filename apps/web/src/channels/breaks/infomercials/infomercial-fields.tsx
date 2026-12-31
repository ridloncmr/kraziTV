import { useState } from "react";
import { CheckboxOption } from "../../../controls/checkbox-option/checkbox-option.js";
import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import {
  type TimeWindow,
  type TimeWindowDraft,
  toTimeWindow,
  toTimeWindowDraft,
} from "../../../controls/time-window/time-window.js";
import { TimeWindowFields } from "../../../controls/time-window/time-window-fields.js";
import type { InfomercialSettings } from "../../../http/contracts/break-settings.js";
import type { ChannelBucket } from "../../../http/contracts/channel-buckets.js";
import { useProgrammingTimezone } from "../../../programming-timezone/use-programming-timezone.js";
import {
  HIDE_TITLES,
  HIDE_TITLES_HINT,
  SAME_WINDOW_TIMES,
} from "../breaks-words.js";
import { hoursHint, infomercialWindowWords } from "../hours/hours-words.js";
import { SettingFailure } from "../settings/setting-failure.js";
import type { BreakSettingsForm } from "../settings/use-break-settings.js";

/** Reads **From** and **To** out of a channel's settings. */
export function toInfomercialWindow({
  infomercialStartMinute: startMinute,
  infomercialEndMinute: endMinute,
}: InfomercialSettings): TimeWindow {
  return { startMinute, endMinute };
}

/**
 * When a channel airs its infomercials and whether the guide names them, below
 * what the bucket holds. Each change is saved as it is made. A time that makes
 * no window, because it is not filled in yet or equals the other, stays in its
 * field unsaved until it does.
 */
export function InfomercialFields({
  contents,
  breakSettings: { settings, readError, failure, choose },
  stale,
  visible,
}: {
  contents: ChannelBucket;
  breakSettings: BreakSettingsForm;
  /** Whether what the bucket gives may not be for the times shown. */
  stale: boolean;
  visible: boolean;
}) {
  const timezone = useProgrammingTimezone(visible);
  // Only the fields that differ, so one changed in another browser still shows.
  const [unsaved, setUnsaved] = useState<Partial<TimeWindowDraft>>({});
  if (!settings) return <RequestFeedback error={readError} />;
  const window = toInfomercialWindow(settings);
  const saved = toTimeWindowDraft(window);
  const shown = { ...saved, ...unsaved };
  const change = (times: TimeWindowDraft) => {
    const { startMinute, endMinute } = toTimeWindow(times);
    const isStartNew = times.start !== saved.start;
    const isEndNew = times.end !== saved.end;
    if (times.start === "" || times.end === "" || startMinute === endMinute) {
      setUnsaved({
        ...(isStartNew && { start: times.start }),
        ...(isEndNew && { end: times.end }),
      });
      return;
    }
    setUnsaved({});
    if (!isStartNew && !isEndNew) return;
    choose({
      ...(isStartNew && { infomercialStartMinute: startMinute }),
      ...(isEndNew && { infomercialEndMinute: endMinute }),
    });
  };
  return (
    <div className="form-stack channel-settings">
      <p className={stale ? "secondary out-of-date" : "secondary"}>
        {infomercialWindowWords(contents, window)}
      </p>
      <div
        // A field left empty goes back to the time that is saved.
        onBlur={() => {
          if (shown.start === "" || shown.end === "") setUnsaved({});
        }}
      >
        <TimeWindowFields
          startLabel="From"
          endLabel="To"
          hint={hoursHint(timezone.data?.programmingTimezone)}
          value={shown}
          onChange={change}
        />
      </div>
      {shown.start !== "" && shown.start === shown.end && (
        <p role="alert" className="error-message">
          {SAME_WINDOW_TIMES}
        </p>
      )}
      <SettingFailure
        of={["infomercialStartMinute", "infomercialEndMinute"]}
        failure={failure}
      />
      <CheckboxOption
        label={HIDE_TITLES}
        description={HIDE_TITLES_HINT}
        checked={settings.hideInfomercialTitles}
        onChange={(hideInfomercialTitles) => choose({ hideInfomercialTitles })}
      />
      <SettingFailure of={["hideInfomercialTitles"]} failure={failure} />
      <RequestFeedback error={readError} />
    </div>
  );
}
