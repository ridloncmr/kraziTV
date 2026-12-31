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
  RULES_UNREAD,
  SAME_WINDOW_TIMES,
} from "../breaks-words.js";
import {
  hoursHint,
  infomercialWindowWords,
  replacedRuleWords,
} from "../hours/hours-words.js";
import type { ChannelProgramming } from "../../use-channel-programming.js";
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
 * what the bucket holds, with the rules that lose hours to it. The times are saved once the focus leaves both, or on
 * Enter, because each save rebuilds the schedule: 10:30 PM is 1 AM on the way,
 * and one end moved past the other makes a window of most of a day. Only then
 * is one the same as the other refused, staying in its field, and an empty
 * one put back to what is saved.
 */
export function InfomercialFields({
  contents,
  breakSettings: { settings, readError, failure, choose },
  rules,
  stale,
  visible,
}: {
  contents: ChannelBucket;
  breakSettings: BreakSettingsForm;
  /** The channel's rules, in saved order. */
  rules: ChannelProgramming["rules"];
  /** Whether what the bucket gives may not be for the times shown. */
  stale: boolean;
  visible: boolean;
}) {
  const timezone = useProgrammingTimezone(visible);
  // Only the fields that differ, so one changed in another browser still shows.
  const [typed, setTyped] = useState<Partial<TimeWindowDraft>>({});
  const [isRefused, setIsRefused] = useState(false);
  if (!settings) return <RequestFeedback error={readError} />;
  const window = toInfomercialWindow(settings);
  const saved = toTimeWindowDraft(window);
  const areRulesStale = stale || rules.loading || rules.error !== undefined;
  const type = (times: TimeWindowDraft) => {
    setIsRefused(false);
    setTyped({
      ...(times.start !== saved.start && { start: times.start }),
      ...(times.end !== saved.end && { end: times.end }),
    });
  };
  const save = () => {
    const filled = {
      ...(typed.start && { start: typed.start }),
      ...(typed.end && { end: typed.end }),
    };
    const times = { ...saved, ...filled };
    const isSameTime = times.start === times.end;
    setIsRefused(isSameTime);
    setTyped(isSameTime ? filled : {});
    if (isSameTime || (!filled.start && !filled.end)) return;
    const { startMinute, endMinute } = toTimeWindow(times);
    choose({
      ...(filled.start && { infomercialStartMinute: startMinute }),
      ...(filled.end && { infomercialEndMinute: endMinute }),
    });
  };
  return (
    <div className="form-stack channel-settings">
      <p className={stale ? "secondary out-of-date" : "secondary"}>
        {infomercialWindowWords(contents, window)}
      </p>
      {rules.data?.map((rule) => {
        const words = replacedRuleWords(rule, contents, window);
        return (
          words && (
            <p
              key={rule.id}
              className={
                areRulesStale ? "warning-label out-of-date" : "warning-label"
              }
            >
              {words}
            </p>
          )
        );
      })}
      {contents.givesWindow && rules.error && (
        <RequestFeedback error={rules.error} message={RULES_UNREAD} />
      )}
      <div
        onBlur={({ currentTarget, relatedTarget }) => {
          if (!currentTarget.contains(relatedTarget)) save();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") save();
        }}
      >
        <TimeWindowFields
          startLabel="From"
          endLabel="To"
          hint={hoursHint(timezone.data?.programmingTimezone)}
          value={{ ...saved, ...typed }}
          onChange={type}
        />
      </div>
      {isRefused && (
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
