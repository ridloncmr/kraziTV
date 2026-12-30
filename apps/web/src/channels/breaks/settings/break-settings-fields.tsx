import { useState } from "react";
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
import type { BreakSettings } from "../../../http/contracts/break-settings.js";
import { useBreakSettings } from "./use-break-settings.js";

/**
 * The settings of a channel's breaks, each saved as it is chosen. While the
 * clock decides how many ads a show gets, that field says so in place of the
 * stored amount, which is back once the clock is on Never. A failed save is
 * told under the field last changed, since the end of the group can be out of
 * sight of it.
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
  const [lastChanged, setLastChanged] = useState<string>();
  /** Saves one field's new choice, and remembers where to tell a failure. */
  const change = (changes: Partial<BreakSettings>) => {
    setLastChanged(Object.keys(changes)[0]);
    void choose(changes);
  };
  /** Why the last save failed, under the field it belongs to. */
  const failureUnder = (setting: keyof BreakSettings) =>
    saveError &&
    lastChanged === setting && (
      <RequestFeedback error={saveError} message={CHECK_THE_SETTINGS} />
    );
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
            onChange={(clockAlignment) => change({ clockAlignment })}
          />
          {failureUnder("clockAlignment")}
          {hasCommercials && (
            <>
              <ChoiceField
                label="Commercials air"
                choices={BREAK_SETTING_CHOICES.commercialsAir}
                value={settings.commercialsAir}
                onChange={(commercialsAir) => change({ commercialsAir })}
              />
              {failureUnder("commercialsAir")}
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
            onChange={(adsInShows) => change({ adsInShows })}
          />
          {failureUnder("adsInShows")}
          <ChoiceField
            label="Ads in movies"
            choices={BREAK_SETTING_CHOICES.adsInMovies}
            value={settings.adsInMovies}
            hint={adAmountWords(adsPerHourMs, "movie")}
            onChange={(adsInMovies) => change({ adsInMovies })}
          />
          {failureUnder("adsInMovies")}
          <ChoiceField
            label="Movie breaks"
            choices={BREAK_SETTING_CHOICES.movieBreaks}
            value={settings.movieBreaks}
            hint={
              settings.movieBreaks === "before_and_after_only"
                ? BEFORE_AND_AFTER_HINT
                : undefined
            }
            onChange={(movieBreaks) => change({ movieBreaks })}
          />
          {failureUnder("movieBreaks")}
          <ChoiceField
            label="Longest break"
            choices={BREAK_SETTING_CHOICES.longestBreakMinutes}
            value={settings.longestBreakMinutes}
            hint={LONGEST_BREAK_HINT}
            onChange={(longestBreakMinutes) => change({ longestBreakMinutes })}
          />
          {failureUnder("longestBreakMinutes")}
        </div>
      )}
      <RequestFeedback loading={loading} error={readError} />
    </fieldset>
  );
}
