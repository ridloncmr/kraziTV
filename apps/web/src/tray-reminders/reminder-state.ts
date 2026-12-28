// Desktop shell state only: whether a tray reminder's balloon may open by
// itself in this browser. Each reminder keeps its choice under its own key,
// in the shape the TMDB reminder always used, so one answer never silences
// another. A reminder that counts what it found also stores the fewest it has
// seen since it was answered, and, for **Remind me after**, the number of new
// ones to wait for (decision 24, and spec 0013 of the MVP). It never reaches the
// server or changes enrichment.
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1_000;

/** How many things wait, by where they were found; a place not known is absent. */
type CountByPlace = Readonly<Record<string, number>>;

/**
 * How many things a reminder found: one number, or a count for each place. By
 * place, one that cannot be counted now keeps the answer it had, while the
 * others are still followed.
 */
export type FoundCount = number | CountByPlace;

/**
 * What the owner last chose: a snooze end, with the count a counting
 * reminder was answered at, or the fewest seen since; a number of new ones to
 * wait for, counted from the fewest seen since; or never again.
 */
type ReminderState =
  | { remindAfter: number; answeredCount?: FoundCount }
  | { afterNew: number; lowestSeen: number }
  | { never: true };

/** Whether a stored value is a count: a whole number, zero or more. */
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/** Whether a stored value is a count for each place. */
const isCountByPlace = (value: unknown): value is CountByPlace =>
  typeof value === "object" &&
  value !== null &&
  Object.values(value).every(isCount);

/** The stored counts by place, or none when the answer stored none. */
const byPlace = (answered: FoundCount | undefined): CountByPlace =>
  typeof answered === "object" ? answered : {};

/** Whether anything was found that had not been when `answered` was stored. */
function foundMore(
  count: FoundCount,
  answered: FoundCount | undefined,
): boolean {
  if (typeof count === "number")
    return count > (typeof answered === "number" ? answered : 0);
  const before = byPlace(answered);
  return Object.entries(count).some(
    ([place, found]) => found > (before[place] ?? 0),
  );
}

/** Reads the stored choice; missing, unreadable, or blocked storage counts as none. */
function readState(storageKey: string): ReminderState | undefined {
  try {
    const value = JSON.parse(
      localStorage.getItem(storageKey) ?? "null",
    ) as unknown;
    if (typeof value !== "object" || value === null) return undefined;
    if ("never" in value && value.never === true) return { never: true };
    if (
      "afterNew" in value &&
      isCount(value.afterNew) &&
      value.afterNew > 0 &&
      "lowestSeen" in value &&
      isCount(value.lowestSeen)
    )
      return { afterNew: value.afterNew, lowestSeen: value.lowestSeen };
    if ("remindAfter" in value && typeof value.remindAfter === "number")
      return "answeredCount" in value &&
        (typeof value.answeredCount === "number" ||
          isCountByPlace(value.answeredCount))
        ? { remindAfter: value.remindAfter, answeredCount: value.answeredCount }
        : { remindAfter: value.remindAfter };
  } catch {
    /* Unreadable state counts as due. */
  }
  return undefined;
}

/** Stores the owner's choice; blocked storage just means the balloon returns next start. */
function writeState(storageKey: string, state: ReminderState): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    /* Private windows may refuse storage; reminding again is harmless. */
  }
}

/**
 * Whether the reminder's balloon may open by itself at `now`. Given a
 * `count`, its snooze must be over and the count, or one place's, must be
 * higher than the fewest seen since the last answer, so what the owner has
 * already seen never brings it back on its own. **Remind me after** has no
 * snooze: it is due once the count is that many above the fewest seen since.
 */
export function isReminderDue(
  storageKey: string,
  now: number,
  count?: FoundCount,
): boolean {
  const state = readState(storageKey);
  if (state === undefined) return true;
  if ("never" in state) return false;
  if ("afterNew" in state)
    return (
      typeof count === "number" && count >= state.lowestSeen + state.afterNew
    );
  return (
    now >= state.remindAfter &&
    (count === undefined || foundMore(count, state.answeredCount))
  );
}

/**
 * **Remind me later**, ✕, Escape, and the main action: wait 7 days from
 * `now`, and remember the `count` answered, if the reminder counts. A place
 * it does not know now keeps its earlier answer.
 */
export function snoozeReminder(
  storageKey: string,
  now: number,
  count?: FoundCount,
): void {
  const remindAfter = now + SNOOZE_MS;
  if (count === undefined) return writeState(storageKey, { remindAfter });
  if (typeof count === "number")
    return writeState(storageKey, { remindAfter, answeredCount: count });
  const earlier = readState(storageKey);
  const before =
    earlier !== undefined && "remindAfter" in earlier
      ? byPlace(earlier.answeredCount)
      : {};
  writeState(storageKey, {
    remindAfter,
    answeredCount: { ...before, ...count },
  });
}

/**
 * **Remind me after**: wait for `afterNew` new ones, counted from the
 * `count` still to decide now, with no 7-day wait.
 */
export function remindAfterNew(
  storageKey: string,
  afterNew: number,
  count: number,
): void {
  writeState(storageKey, { afterNew, lowestSeen: count });
}

/**
 * Lowers an answer's stored count to `count` when fewer are left, so new ones
 * are counted from there and dealing with the ones the balloon showed never
 * holds it back. Counts by place are lowered place by place. **Don't remind
 * me** is left alone, and so is an answer that stored no count. Only a count
 * the shell actually read may reach it, never a guess of 0.
 */
export function recordCountSeen(storageKey: string, count: FoundCount): void {
  const state = readState(storageKey);
  if (state === undefined || "never" in state) return;
  if ("afterNew" in state) {
    if (typeof count === "number" && count < state.lowestSeen)
      writeState(storageKey, { ...state, lowestSeen: count });
    return;
  }
  const answered = state.answeredCount;
  if (typeof count === "number") {
    if (typeof answered === "number" && count < answered)
      writeState(storageKey, { ...state, answeredCount: count });
    return;
  }
  const before = byPlace(answered);
  const fewer = Object.entries(count).filter(
    ([place, found]) => found < (before[place] ?? 0),
  );
  if (fewer.length > 0)
    writeState(storageKey, {
      ...state,
      answeredCount: { ...before, ...Object.fromEntries(fewer) },
    });
}

/** **Don't remind me**: the balloon never opens by itself again here. */
export function stopReminder(storageKey: string): void {
  writeState(storageKey, { never: true });
}
