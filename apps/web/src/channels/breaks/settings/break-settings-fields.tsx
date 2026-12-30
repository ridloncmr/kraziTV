import { ChoiceField } from "../../../controls/choice-field/choice-field.js";
import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import {
  adAmountWords,
  BEFORE_AND_AFTER_HINT,
  BREAK_SETTING_CHOICES,
  BREAK_SETTINGS,
  CHECK_THE_SETTINGS,
  CLOCK_HINT,
  LONGEST_BREAK_HINT,
  SET_BY_THE_CLOCK,
  SET_BY_THE_CLOCK_HINT,
} from "../breaks-words.js";
import { useBreakSettings } from "./use-break-settings.js";

/**
 * The settings of a channel's breaks, each saved as it is chosen. While the
 * clock decides how many ads a show gets, that field says so in place of the
 * stored amount, which is back once the clock is on Never.
 */
export function BreakSettingsFields({
  channelId,
  hasCommercials,
  visible,
}: {
  channelId: string;
  /** Whether Commercials holds something, without which where they air is no choice. */
  hasCommercials: boolean;
  visible: boolean;
}) {
  const { settings, adsPerHourMs, loading, readError, saveError, choose } =
    useBreakSettings(channelId, visible);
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
            onChange={(clockAlignment) => void choose({ clockAlignment })}
          />
          {hasCommercials && (
            <ChoiceField
              label="Commercials air"
              choices={BREAK_SETTING_CHOICES.commercialsAir}
              value={settings.commercialsAir}
              onChange={(commercialsAir) => void choose({ commercialsAir })}
            />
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
            onChange={(adsInShows) => void choose({ adsInShows })}
          />
          <ChoiceField
            label="Ads in movies"
            choices={BREAK_SETTING_CHOICES.adsInMovies}
            value={settings.adsInMovies}
            hint={adAmountWords(adsPerHourMs, "movie")}
            onChange={(adsInMovies) => void choose({ adsInMovies })}
          />
          <ChoiceField
            label="Movie breaks"
            choices={BREAK_SETTING_CHOICES.movieBreaks}
            value={settings.movieBreaks}
            hint={
              settings.movieBreaks === "before_and_after_only"
                ? BEFORE_AND_AFTER_HINT
                : undefined
            }
            onChange={(movieBreaks) => void choose({ movieBreaks })}
          />
          <ChoiceField
            label="Longest break"
            choices={BREAK_SETTING_CHOICES.longestBreakMinutes}
            value={settings.longestBreakMinutes}
            hint={LONGEST_BREAK_HINT}
            onChange={(longestBreakMinutes) =>
              void choose({ longestBreakMinutes })
            }
          />
        </div>
      )}
      <RequestFeedback
        loading={loading}
        error={saveError ?? readError}
        message={saveError && CHECK_THE_SETTINGS}
      />
    </fieldset>
  );
}
