import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Tooltip } from "../controls/popups/tooltip.js";
import type { TrayReminder, TrayStatusWords } from "./contracts.js";
import { GreggFigure } from "./drawings/gregg-figure.js";
import { GreggHead } from "./drawings/gregg-head.js";
import {
  isReminderDue,
  recordCountSeen,
  remindAfterNew,
  snoozeReminder,
  stopReminder,
  type FoundCount,
} from "./reminder-state.js";
import {
  BALLOON_WORDS,
  REMIND_AFTER_NEW_WORDS,
} from "./tray-reminder-words.js";
import { frontDialogs, useCoveredDialogs } from "./use-covered-dialogs.js";

// The status balloon's key; no reminder's storage key is ever this.
const STATUS_KEY = "status";
// Remind me after's first number and its largest (spec 0006, Tray reminders).
const FIRST_AFTER_NEW = 5;
const MOST_AFTER_NEW = 99;

/** The open balloon, which may be standing aside for a dialog. */
interface OpenBalloon {
  /** Its reminder's storage key, or the status's. */
  key: string;
  /** Whether the owner just asked for it, so only then it takes the focus. */
  focus: boolean;
  /** The dialogs open when the owner asked for it, which it may cover. */
  over: Element[];
  /** Whether it is out of sight because it would cover any other dialog. */
  aside: boolean;
}

/**
 * The reminder the icon carries: the one whose balloon is open, so nothing
 * closes a balloon the owner is reading while it still applies; else the
 * first due, so an answered reminder never silences a later one; else the
 * first that shows, so the icon is never lost. One told once never takes the
 * icon without its balloon, and keeps it open even when it no longer applies:
 * it is never told again, so closing unread would lose it. Only leaving the
 * list, once it has become untrue, closes it.
 */
function leadingReminder(
  reminders: readonly TrayReminder[],
  openKey: string | undefined,
): TrayReminder | undefined {
  const showing = reminders.filter(({ shows, holds, once, storageKey }) =>
    once
      ? storageKey === openKey ||
        (holds && isReminderDue(storageKey, Date.now()))
      : shows,
  );
  return (
    showing.find(({ storageKey }) => storageKey === openKey) ??
    showing.find(({ storageKey, count }) =>
      isReminderDue(storageKey, Date.now(), count),
    ) ??
    showing[0]
  );
}

/**
 * Records **Remind me later** and whatever counts as it. One told once was
 * recorded when it came in sight, and a snooze would bring it back.
 */
function snooze({ storageKey, count, once }: TrayReminder): void {
  if (!once) snoozeReminder(storageKey, Date.now(), count);
}

/**
 * The system tray's one reminder icon, Gregg's head, and the one balloon it
 * opens (spec 0006, Tray reminders). One reminder leads (`leadingReminder`):
 * the icon carries its title and opens its balloon. A reminder's balloon
 * opens by itself at most once per desktop start, the first time it leads
 * with its condition holding and its stored choice due, which may be
 * mid-session. It never blocks a window and never takes focus by itself.
 * While it would lie over a dialog of the front window it stands aside, and
 * comes back when it no longer would. Only a balloon that has been in sight
 * counts as opened. Clicking the icon shows it over the dialogs open then.
 * A reminder may also offer **Remind me after** a number of new ones,
 * counted from the fewest it has been seen with since. While no
 * reminder shows, a `status` such as running lookups takes the
 * icon: its balloon opens only when asked and has only ✕, with nothing to
 * answer or store.
 */
export function TrayReminders({
  reminders,
  status,
}: {
  /** Every reminder in the spec's order, as the shell evaluates them now. */
  reminders: readonly TrayReminder[];
  /** Work under way the owner can read about, or undefined when there is none. */
  status?: TrayStatusWords | undefined;
}) {
  const [opened, setOpened] = useState<OpenBalloon>();
  const balloon = useRef<HTMLDivElement>(null);
  /** Stands the balloon aside or brings it back, never with the focus. */
  const standAside = useCallback(
    (covered: Element[]) =>
      setOpened((current) => {
        if (!current) return current;
        const aside = covered.some((dialog) => !current.over.includes(dialog));
        return aside === current.aside
          ? current
          : { ...current, aside, focus: false };
      }),
    [],
  );
  useCoveredDialogs(balloon, opened !== undefined, standAside);
  const lead = leadingReminder(reminders, opened?.key);
  // Reminders that have had their one automatic open this desktop start.
  const openedBySelf = useRef(new Set<string>());
  // The button a balloon the owner opened focuses: its main action, or a
  // status's close.
  const focusOnOpen = useRef<HTMLButtonElement>(null);
  const sentenceId = useId();
  const leadKey = lead?.storageKey;
  const leadHolds = lead?.holds === true;
  const leadOnce = lead?.once === true;
  const leadCount = lead?.count;
  // One value the effect below can follow: a count by place is a new object on
  // every render.
  const leadDue =
    lead !== undefined &&
    isReminderDue(lead.storageKey, Date.now(), lead.count);
  useEffect(() => {
    // Decided once per reminder, the first time it leads holding, so a
    // later refresh never reopens a balloon the owner closed.
    if (leadKey === undefined || !leadHolds) return;
    if (openedBySelf.current.has(leadKey)) return;
    if (!leadDue) {
      openedBySelf.current.add(leadKey);
      return;
    }
    // Aside until it is measured, which happens before it is painted.
    setOpened(
      (current) =>
        current ?? { key: leadKey, focus: false, over: [], aside: true },
    );
  }, [leadKey, leadHolds, leadDue]);
  const inSight = opened !== undefined && !opened.aside;
  const leadInSight = inSight && opened.key === leadKey;
  useEffect(() => {
    // Its one automatic open is spent only once the owner could see it, so
    // one that ends or is reloaded while it stands aside opens again.
    if (leadKey === undefined || !leadInSight) return;
    if (leadHolds || leadOnce) openedBySelf.current.add(leadKey);
    // Told now, however the balloon closes.
    if (leadOnce) stopReminder(leadKey);
  }, [leadKey, leadInSight, leadHolds, leadOnce]);
  useEffect(() => {
    if (opened?.focus) focusOnOpen.current?.focus();
  }, [opened]);
  // Every known count as one value the effect below can follow. A count is
  // known only once the shell has read it for a settled library, so a guess
  // of 0 while files are left or a read is out never lowers what was seen.
  const counts = JSON.stringify(
    reminders.flatMap(({ storageKey, count }) =>
      count === undefined ? [] : [[storageKey, count]],
    ),
  );
  useEffect(() => {
    // Lowers each answer's stored count whether or not its reminder shows,
    // since everything decided or scanned is when it falls furthest.
    for (const [storageKey, count] of JSON.parse(counts) as [
      string,
      FoundCount,
    ][])
      recordCountSeen(storageKey, count);
  }, [counts]);

  // What the icon carries: the leading reminder, else the status. The
  // status's key is fixed, so its balloon stays open as its count moves.
  const shownKey = lead ? leadKey : status && STATUS_KEY;
  const words = lead?.words ?? status;
  // A balloon whose reminder stops showing closes unrecorded, so if it leads
  // again later only the icon returns.
  if (opened && opened.key !== shownKey) setOpened(undefined);
  if (shownKey === undefined || !words) return null;

  const open = opened?.key === shownKey;
  /** Closes the balloon after recording the owner's choice, if it has one. */
  const close = (record?: () => void) => {
    record?.();
    setOpened(undefined);
  };
  /** ✕ and Escape: the same as **Remind me later**; a status only closes. */
  const dismiss = () => close(lead && (() => snooze(lead)));
  return (
    <div className="tray-reminders">
      <Tooltip id="tray-reminder-tip" text={words.title} placement="above-end">
        <button
          className="tray-reminder-icon"
          aria-label={words.title}
          aria-expanded={open && inSight}
          onClick={() =>
            setOpened({
              key: shownKey,
              focus: true,
              over: frontDialogs(),
              aside: false,
            })
          }
        >
          <GreggHead />
        </button>
      </Tooltip>
      {open && (
        <div
          ref={balloon}
          className={inSight ? "tray-balloon" : "tray-balloon aside"}
          role="dialog"
          aria-label={words.title}
          aria-describedby={sentenceId}
          onKeyDown={(event) => {
            if (event.key === "Escape") dismiss();
          }}
        >
          <button
            // A status has no main action, so its close takes the focus.
            ref={lead ? undefined : focusOnOpen}
            className="tray-balloon-close"
            aria-label={BALLOON_WORDS.close}
            onClick={dismiss}
          >
            ✕
          </button>
          <div className="tray-balloon-head">
            <span
              className="tray-balloon-gregg"
              role="img"
              aria-label={BALLOON_WORDS.assistant}
            >
              <GreggFigure />
            </span>
            <div>
              <strong>{words.title}</strong>
              <p className="tray-balloon-quip">{words.quip}</p>
            </div>
          </div>
          <p id={sentenceId}>{words.sentence}</p>
          {lead && (
            <div className="tray-balloon-actions">
              <button
                ref={focusOnOpen}
                onClick={() =>
                  close(() => {
                    snooze(lead);
                    lead.act();
                  })
                }
              >
                {lead.words.action}
              </button>
              {!lead.once && (
                <>
                  <button onClick={dismiss}>{BALLOON_WORDS.later}</button>
                  <button
                    onClick={() => close(() => stopReminder(lead.storageKey))}
                  >
                    {BALLOON_WORDS.never}
                  </button>
                </>
              )}
            </div>
          )}
          {lead?.offersAfterNew && typeof leadCount === "number" && (
            <RemindAfterNew
              choose={(afterNew) =>
                close(() =>
                  remindAfterNew(lead.storageKey, afterNew, leadCount),
                )
              }
            />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Collections ready's **Remind me after** row (decision 24, amended): the
 * button, a number field, and "new ones". The button and Enter in the field
 * both choose it; a number outside 1 to 99, or not whole, is refused under
 * the row and nothing is chosen. The form skips the browser's own
 * validation, so its bubble never stands in for the balloon's words, and
 * Escape bubbles to the balloon, which closes as ✕ does. It mounts with
 * the balloon, so each open starts again at 5.
 */
function RemindAfterNew({
  choose,
}: {
  /** Records the number chosen and closes the balloon. */
  choose: (afterNew: number) => void;
}) {
  const [value, setValue] = useState(String(FIRST_AFTER_NEW));
  const [refused, setRefused] = useState(false);
  const refusalId = useId();
  return (
    <form
      className="tray-balloon-after"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        // An emptied field reads as 0, which is refused like any other.
        const afterNew = Number(value);
        if (
          Number.isInteger(afterNew) &&
          afterNew >= 1 &&
          afterNew <= MOST_AFTER_NEW
        )
          choose(afterNew);
        else setRefused(true);
      }}
    >
      <div className="tray-balloon-after-row">
        <button type="submit">{REMIND_AFTER_NEW_WORDS.action}</button>
        <input
          type="number"
          min={1}
          max={MOST_AFTER_NEW}
          step={1}
          aria-label={REMIND_AFTER_NEW_WORDS.field}
          aria-invalid={refused}
          aria-describedby={refused ? refusalId : undefined}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setRefused(false);
          }}
        />
        <span>{REMIND_AFTER_NEW_WORDS.unit}</span>
      </div>
      {refused && (
        <p id={refusalId} role="alert" className="error-message">
          {REMIND_AFTER_NEW_WORDS.refusal}
        </p>
      )}
    </form>
  );
}
