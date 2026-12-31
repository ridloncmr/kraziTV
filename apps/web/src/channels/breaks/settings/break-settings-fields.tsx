import { ChoiceField } from "../../../controls/choice-field/choice-field.js";
import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import {
  adAmountWords,
  BEFORE_AND_AFTER_HINT,
  BREAK_SETTING_CHOICES,
  BREAK_SETTINGS,
  CLOCK_HINT,
  LONGEST_BREAK_HINT,
  SET_BY_THE_CLOCK,
  SET_BY_THE_CLOCK_HINT,
} from "../breaks-words.js";
import { SettingFailure } from "./setting-failure.js";
import type { BreakSettingsForm } from "./use-break-settings.js";

/**
 * The settings of a channel's breaks, each saved as it is chosen. While the
 * clock decides how many ads a show gets, that field says so in place of the
 * stored amount, which is back once the clock is on Never.
 */
export function BreakSettingsFields({
  breakSettings: { settings, adsPerHourMs, readError, failure, choose },
  hasCommercials,
}: {
  breakSettings: BreakSettingsForm;
  /** Whether Commercials holds something, without which where they air is no choice. */
  hasCommercials: boolean;
}) {
  const isSetByClock = settings?.clockAlignment !== "never";
  return (
    <fieldset>
      <legend>{BREAK_SETTINGS}</legend>
      {settings && adsPerHourMs && (
        <div className="form-stack channel-settings">
          <ChoiceField
            label="Line up with the clock"
            choices={BREAK_SETTING_CHOICES.clockAlignment}
            value={settings.clockAlignment}
            hint={CLOCK_HINT}
            onChange={(clockAlignment) => choose({ clockAlignment })}
          />
          <SettingFailure of={["clockAlignment"]} failure={failure} />
          {hasCommercials && (
            <>
              <ChoiceField
                label="Commercials air"
                choices={BREAK_SETTING_CHOICES.commercialsAir}
                value={settings.commercialsAir}
                onChange={(commercialsAir) => choose({ commercialsAir })}
              />
              <SettingFailure of={["commercialsAir"]} failure={failure} />
            </>
          )}
          <ChoiceField
            label="Ads in shows"
            choices={
              isSetByClock
                ? [{ value: settings.adsInShows, label: SET_BY_THE_CLOCK }]
                : BREAK_SETTING_CHOICES.adsInShows
            }
            value={settings.adsInShows}
            disabled={isSetByClock}
            hint={
              isSetByClock
                ? SET_BY_THE_CLOCK_HINT
                : adAmountWords(adsPerHourMs, "episode")
            }
            onChange={(adsInShows) => choose({ adsInShows })}
          />
          <SettingFailure of={["adsInShows"]} failure={failure} />
          <ChoiceField
            label="Ads in movies"
            choices={BREAK_SETTING_CHOICES.adsInMovies}
            value={settings.adsInMovies}
            hint={adAmountWords(adsPerHourMs, "movie")}
            onChange={(adsInMovies) => choose({ adsInMovies })}
          />
          <SettingFailure of={["adsInMovies"]} failure={failure} />
          <ChoiceField
            label="Movie breaks"
            choices={BREAK_SETTING_CHOICES.movieBreaks}
            value={settings.movieBreaks}
            hint={
              settings.movieBreaks === "before_and_after_only"
                ? BEFORE_AND_AFTER_HINT
                : undefined
            }
            onChange={(movieBreaks) => choose({ movieBreaks })}
          />
          <SettingFailure of={["movieBreaks"]} failure={failure} />
          <ChoiceField
            label="Longest break"
            choices={BREAK_SETTING_CHOICES.longestBreakMinutes}
            value={settings.longestBreakMinutes}
            hint={LONGEST_BREAK_HINT}
            onChange={(longestBreakMinutes) => choose({ longestBreakMinutes })}
          />
          <SettingFailure of={["longestBreakMinutes"]} failure={failure} />
        </div>
      )}
      <RequestFeedback error={readError} />
    </fieldset>
  );
}
