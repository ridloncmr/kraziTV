# Floating Holidays

Status: Draft

## Problem

A programming rule's dates are `any`, `one_off` (a `YYYY-MM-DD` range), or
`annual` (an `MM-DD` range) ([spec 0005](0005-recurring-programming-rules.md),
`packages/krazi-brain/src/calendar/contracts.ts`). Many of the days networks
program around are not fixed dates. They are the nth or last weekday of a
month, so their date moves every year:

| Day          | Rule                     | 2026   | 2027   | 2028   |
| ------------ | ------------------------ | ------ | ------ | ------ |
| Memorial Day | Last Monday of May       | May 25 | May 31 | May 29 |
| Labor Day    | 1st Monday of September  | Sep 7  | Sep 6  | Sep 4  |
| Thanksgiving | 4th Thursday of November | Nov 26 | Nov 25 | Nov 23 |
| Mother's Day | 2nd Sunday of May        | May 10 | May 9  | May 14 |

Real networks run marathons on exactly these days. On 2026-12-22, twelve
network-style channels were built on the owner's library through the API. A
Thanksgiving marathon could only be saved as a one-off range the owner must
re-enter every year. The owner's existing channels showed the same gap worked
around by hand: a "Thanksgiving" rule saved as **Every year** 11-01 through
11-27, and an "Easter" rule saved as 03-25 through 04-02. The first runs
most of November and misses Thanksgiving whenever it falls on the 28th; the
second misses Easter in most years. The wiki's Scenarios page even says
Thanksgiving specials are "the Christmas scenario with different dates", which
the current date kinds cannot deliver.

## Goals

- A rule can apply every year on the nth or last weekday of a month, such as
  the 4th Thursday of November, without yearly edits.
- A rule can cover a few days around that day, such as Thanksgiving through
  the following Sunday, or the weekend before Memorial Day.
- Owners pick common US holidays by name, and any owner can enter any nth
  weekday of any month.
- Calendar interpretation is spec 0005's, unchanged: programming timezone,
  inclusive dates, half-open windows, midnight-crossing windows belonging to
  the day they start, and daylight-saving handling.

## Non-goals

- Easter and other dates computed from a lunar or ecclesiastical calendar.
  See **Decisions**.
- Shifting a holiday by a number of days. Widening it with days before and
  after, then narrowing with **Days**, covers the known cases (see
  **Combining conditions**).
- A fifth-weekday occurrence. It does not exist every year; **Last** covers
  the common need.
- A holiday table in kraziBrain, holiday names stored on rules, or holiday
  presets for countries other than the US.
- Converting existing **Every year** rules that approximate a floating
  holiday. kraziTV cannot know the owner's intent.
- Showing the next dates a rule covers in the Rules list. See **Open
  Questions**.

## Dependencies And Spec Boundary

Extends spec 0005's **Calendar Interpretation** with one date kind. Everything
else in spec 0005 and in
[spec 0009](0009-combined-programming-rules.md) (active rules, priority,
rotation contexts, turn boundaries, change handling) applies unchanged: a
floating holiday decides only whether a rule's date condition holds on a
local date. Reservations (specs 0006 and 0007) still take precedence over
every rule.

## Decisions

| Question                                           | Decision                                                                     | Why                                                                                                                                                                                                                                                                 |
| -------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shape of the date kind                             | `{ kind: "nth_weekday", month, weekday, occurrence, daysBefore, daysAfter }` | Expresses every US federal floating holiday and the common observances with three numbers. Occurrences 1 to 4 and last exist in every month of every year, so a valid rule never names a day that is missing.                                                       |
| How "last" is written                              | `occurrence: -1`, from the API to the database                               | iCalendar's `BYDAY=-1MO` convention. One encoding end to end needs no codec, and the API is read by the web app and scripts, not typed by owners.                                                                                                                   |
| Cover days around the holiday?                     | Yes: `daysBefore` and `daysAfter`, each 0 to 6, default 0                    | Thanksgiving weekend and Memorial Day weekend cannot be expressed by any other condition, because their dates move. Capping each side at 6 keeps a covered span under two weeks, so a local date can match at most one year's occurrence.                           |
| Shift instead of widen?                            | No                                                                           | Widening plus the existing **Days** condition already gives a shift: Black Friday is Thanksgiving with 1 day after, Fridays only. One mechanism, not two.                                                                                                           |
| Named holidays: web presets or a kraziBrain table? | Web presets that fill in the fields; nothing about them is stored            | kraziBrain stays locale-free and evaluates only numbers. Naming stored rules after presets would mislabel non-US owners: Canadian Thanksgiving is the 2nd Monday of October, the same fields as Columbus Day. The owner's rule name already says what it is for.    |
| Which presets                                      | US federal floating holidays plus Mother's Day and Father's Day              | kraziTV is US-centric today. Every other country's floating days are reachable by entering the fields.                                                                                                                                                              |
| Super Bowl                                         | Not a preset                                                                 | The NFL sets its date. It moved from the 1st to the 2nd Sunday of February when the season grew in 2021, and can move again. An owner can still enter the 2nd Sunday of February.                                                                                   |
| Easter                                             | Out of scope                                                                 | It is not an nth weekday: it needs a computus, and Western and Orthodox Easter differ, which is an owner choice this kind does not model. If wanted later it gets its own date kind reusing `daysBefore` and `daysAfter`. A one-off range per year works meanwhile. |
| **Days** that miss every covered date              | Refused                                                                      | A floating holiday's weekdays are fixed, so such a rule would never apply. Refusing names the mistake instead of saving a silent rule.                                                                                                                              |

## User-Facing Behavior

### The When tab

The **Dates** drop-down on a rule's **When** tab gains one choice:

| Choice                                 | What it covers                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------ |
| **Any date**                           | Unchanged                                                                      |
| **Between two dates**                  | Unchanged                                                                      |
| **Every year between two dates**       | Unchanged                                                                      |
| **Every year on a holiday that moves** | The nth or last weekday of a month, every year, plus any days before and after |

Choosing it shows:

- **Fill in a US holiday**: a drop-down that fills in the fields below and
  then returns to its prompt. It stores nothing. Its choices, in calendar
  order:

  | Choice                                                 | Fills in                |
  | ------------------------------------------------------ | ----------------------- |
  | **Martin Luther King Jr. Day (3rd Monday of January)** | 3rd, Monday, January    |
  | **Presidents' Day (3rd Monday of February)**           | 3rd, Monday, February   |
  | **Mother's Day (2nd Sunday of May)**                   | 2nd, Sunday, May        |
  | **Memorial Day (last Monday of May)**                  | Last, Monday, May       |
  | **Father's Day (3rd Sunday of June)**                  | 3rd, Sunday, June       |
  | **Labor Day (1st Monday of September)**                | 1st, Monday, September  |
  | **Columbus Day (2nd Monday of October)**               | 2nd, Monday, October    |
  | **Thanksgiving (4th Thursday of November)**            | 4th, Thursday, November |

  A preset leaves **Days before** and **Days after** as they are.

- Three drop-downs that read as a sentence: **The** [**1st**, **2nd**,
  **3rd**, **4th**, **Last**] [**Sunday** … **Saturday**] **of** [**January**
  … **December**]. They start at the 1st Sunday of January.
- **Days before** and **Days after**, each 0 to 6, starting at 0.
- The hint: "Like Thanksgiving, the 4th Thursday of November. Days after 3
  runs Thursday through Sunday. For a holiday on the same date every year,
  like Christmas, choose Every year between two dates."

**Days** and **Only during certain hours** combine with it as they combine
with every date choice: all conditions must hold.

### Combining conditions

| Owner wants                     | Holiday fields                  | Before | After | **Days** |
| ------------------------------- | ------------------------------- | ------ | ----- | -------- |
| Thanksgiving Day                | 4th Thursday of November        | 0      | 0     | none     |
| Thanksgiving weekend, Thu–Sun   | 4th Thursday of November        | 0      | 3     | none     |
| Black Friday only               | 4th Thursday of November        | 0      | 1     | Fri      |
| Memorial Day weekend, Sat–Mon   | Last Monday of May              | 2      | 0     | none     |
| Election Day                    | 1st Monday of November          | 0      | 1     | Tue      |
| Thanksgiving night, 8 PM – 2 AM | 4th Thursday of November, hours | 0      | 0     | none     |

The last row runs into early Friday morning, because hours that cross
midnight count as the day they began.

With [spec 0009](0009-combined-programming-rules.md)'s priorities, a
Thanksgiving rule set to **Take over the channel** at priority 4 replaces a
November **Mix into the lineup** rule at priority 3 for those days only, then
the November rule resumes.

### Rules list and Preview

The Rules list's **When** column words the new kind:

| Fields                                      | Words                                                          |
| ------------------------------------------- | -------------------------------------------------------------- |
| 4th Thursday of November, 0, 0              | `Every year, 4th Thursday of November`                         |
| 4th Thursday of November, 0 before, 3 after | `Every year, 4th Thursday of November and 3 days after`        |
| Last Monday of May, 2 before, 0 after       | `Every year, last Monday of May and 2 days before`             |
| Last Monday of May, 1 before, 1 after       | `Every year, last Monday of May, 1 day before and 1 day after` |

Other conditions follow as today, joined by `·`. The words never name a
preset; the owner's rule name does that.

The **Preview** tab is unchanged: a turn a floating-holiday rule chooses reads
**chosen by** the rule's name, and a rule weeks away shows once its day is
near, as for every rule.

### Refusals

If a field is wrong, **OK** names the tab and what to fix, as today:

| Problem                                                      | Message                                                    |
| ------------------------------------------------------------ | ---------------------------------------------------------- |
| **Days** ticked, but none falls on a date the holiday covers | "On the When tab, tick a day the holiday's dates include." |

The drop-downs offer only valid values, so the other value checks reach only
API callers.

## Technical Behavior

### Date condition

`DateCondition` in `packages/krazi-brain/src/calendar/contracts.ts` gains:

```ts
| {
    kind: "nth_weekday";
    /** 1 for January through 12 for December. */
    month: number;
    /** 0 for Sunday through 6 for Saturday, as rule weekdays number them. */
    weekday: number;
    /** 1 to 4, or -1 for the last. */
    occurrence: number;
    /** Whole days before the holiday also covered, 0 to 6. */
    daysBefore: number;
    /** Whole days after the holiday also covered, 0 to 6. */
    daysAfter: number;
  }
```

The holiday's date in year `Y` is pure `YYYY-MM-DD` arithmetic, independent of
timezone:

- Occurrence 1 to 4: the first `weekday` on or after day 1 of `month`, plus
  `7 × (occurrence − 1)` days.
- Occurrence -1: the last `weekday` on or before the month's last day.

`dateApplies` in `packages/krazi-brain/src/calendar/applicability.ts` reads a
local date `D` in year `Y` as covered when, for some year in `Y − 1`, `Y`, and
`Y + 1`, the holiday `H` in that year satisfies
`H − daysBefore ≤ D ≤ H + daysAfter`. Checking the neighbouring years lets a
span cross New Year in either direction; the 6-day cap means at most one year
matches. The local date comes from `toLocalTime` in the programming timezone,
as for every date kind, so the existing midnight-crossing window rule in
`appliesAt` applies unchanged.

`nextApplicabilityChange` needs no change: it already steps at every local
midnight, and a date condition can only change there. Daylight-saving days
keep spec 0005's handling, so a holiday on a 23- or 25-hour day covers every
instant of that local date.

### Validation

`findCalendarProblem` in `packages/krazi-brain/src/calendar/calendar-problems.ts`
stays the one calendar rule and adds, for `nth_weekday`, each with its field
path:

| Field                     | Valid when                                              |
| ------------------------- | ------------------------------------------------------- |
| `["dates", "month"]`      | An integer 1 to 12                                      |
| `["dates", "weekday"]`    | An integer 0 to 6                                       |
| `["dates", "occurrence"]` | 1, 2, 3, 4, or -1                                       |
| `["dates", "daysBefore"]` | An integer 0 to 6                                       |
| `["dates", "daysAfter"]`  | An integer 0 to 6                                       |
| `["weekdays"]`            | Null, or names at least one weekday in the covered span |

The covered span's weekdays are fixed: `weekday − daysBefore` through
`weekday + daysAfter`, modulo 7. A span of 7 or more days covers every
weekday.

### API

The `dates` union in `apps/server/src/programming-rules/rule-routes.ts` adds
one shape and, as today, leaves value checks to `findCalendarProblem`:

```json
{
  "kind": "nth_weekday",
  "month": 11,
  "weekday": 4,
  "occurrence": 4,
  "daysBefore": 0,
  "daysAfter": 3
}
```

`daysBefore` and `daysAfter` default to 0 when omitted. Rule responses return
the same shape. Creating, editing, or deleting such a rule is a rule change
with today's finish-or-interrupt handling; nothing new regenerates.

The web contract in `apps/web/src/http/contracts/programming.ts`, the draft in
`apps/web/src/channels/rules/rule-draft.ts`, the dialog in `rule-dialog.tsx`,
the words in `rule-words.ts`, and the refusal words in
`apps/web/src/http/refusal-words.ts` follow the shapes above. The presets live
only in the web app.

## Data Model Impact

- `programming_rules` gains five nullable integer columns: `nth_month`,
  `nth_weekday`, `nth_occurrence`, `days_before`, and `days_after`.
- `date_kind` accepts `'nth_weekday'`. The `programming_rules_dates` check
  from `apps/server/src/database/migrations/024-programming-rules.ts` requires
  the five columns set and in range, and the four date-string columns null,
  for that kind; every other kind requires the five columns null.
- SQLite cannot alter a check, so the migration rebuilds the table with
  foreign-key enforcement off and a `foreign_key_check` before commit, as
  `034-rule-priority-range.ts` does. Existing rows keep their values and get
  nulls in the new columns. Its down migration refuses while any rule uses
  `nth_weekday`, rather than dropping a rule.
- `rule-rows.ts` maps the columns both ways; `programming-rule-table.ts`
  types them.
- No change to rule sources, blocks, checkpoints, or schedule entries.

## Architecture Boundaries

| Area              | Impact                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------- |
| Schedule          | Rules select blocks on the new dates; covered windows and regeneration are unchanged    |
| Playout timeline  | None; follows schedule entries                                                          |
| Channel state     | None                                                                                    |
| kraziBrain        | Owns the date condition, its date arithmetic, and its validation; knows no holiday name |
| SignalPackager    | None                                                                                    |
| Provider adapters | None; the guide shows whatever entries result                                           |

The server owns the migration, the API shape, and the row mapping. The web
app owns the presets and their names.

No accepted ADR conflicts with this spec. Dates stay local calendar strings
evaluated in the programming timezone, as spec 0005's date kinds already are,
and instants stay integer UTC milliseconds
([ADR 0007](../../../../adrs/0007-integer-millisecond-time.md)).

## Documentation Impact

In the implementing change:

- `wiki/Rules.md`: add the new **Dates** choice, the preset drop-down, **Days
  before** and **Days after**, and the refusal to the **When** section.
- `wiki/Scenarios.md`: reword the line saying Thanksgiving is the Christmas
  scenario with different dates, pointing at the new choice.
- Refresh the wiki's **When** tab screenshot with
  `scripts/live-app/wiki-screenshots.mjs`.
- `GLOSSARY.md`: add **Floating holiday**.
- Add the spec to the programming feature README's **Related Specs** table.
- Add a plan ticket with its `**Status**` block, then run
  `npm run plan:status`.

## Open Questions

- Should the Rules list or **When** tab show the next dates a rule covers,
  such as "Next: Nov 26 – Nov 29, 2026"? The web app does not depend on
  kraziBrain, so this needs a server-computed field. Deferred until owners
  ask.
- Should presets follow the programming timezone's region, offering Canadian
  Thanksgiving or UK bank holidays? This spec ships the US list only.
- Should Easter get its own date kind, and which Easter? See **Decisions**.

## Acceptance Criteria

- A rule on the 4th Thursday of November applies on 2026-11-26, 2027-11-25,
  and 2028-11-23, and on no other date in those years.
- A rule on the last Monday of May applies on 2027-05-31. A rule on the last
  Friday of May applies on 2026-05-29, and one on the 4th Friday on
  2026-05-22.
- In `America/New_York`, the 2026 Thanksgiving rule applies from
  2026-11-26T05:00:00Z up to, not including, 2026-11-27T05:00:00Z, and not at
  2026-11-26T03:00:00Z.
- Thanksgiving with 3 days after applies 2026-11-26 through 2026-11-29.
  Memorial Day with 2 days before applies 2027-05-29 through 2027-05-31.
- The last Sunday of December with 6 days after applies 2026-12-27 through
  2027-01-02. The 1st Monday of January with 6 days before applies
  2026-12-29 through 2027-01-04.
- Thanksgiving with 1 day after and **Days** Friday applies only on
  2026-11-27. The 1st Monday of November with 1 day after and **Days** Tuesday
  applies only on 2026-11-03.
- Thanksgiving with hours 8:00 PM to 2:00 AM applies at 1:00 AM local on
  2026-11-27 and not at 1:00 AM local on 2026-11-26.
- In `America/New_York`, a rule on the 1st Sunday of November applies for all
  25 hours of 2026-11-01, from 2026-11-01T04:00:00Z to 2026-11-02T05:00:00Z.
- `nextApplicabilityChange` steps through a floating-holiday rule at local
  midnights, and generation in chunks produces the same blocks as one pass.
- The API refuses a month outside 1 to 12, a weekday outside 0 to 6, an
  occurrence other than 1 to 4 or -1, and days before or after outside 0 to 6
  or not whole, each naming its field. It refuses Thanksgiving with 3 days
  after and **Days** Monday, naming `weekdays`, and accepts it with **Days**
  Saturday.
- The API defaults omitted `daysBefore` and `daysAfter` to 0 and returns the
  saved shape unchanged.
- The migration keeps every existing rule as it was, the table check refuses
  an `nth_weekday` row missing a field or with a date string set, and the
  down migration refuses while such a rule exists.
- The Rules list reads `Every year, 4th Thursday of November and 3 days after`
  for Thanksgiving weekend.
- Choosing **Thanksgiving (4th Thursday of November)** in **Fill in a US
  holiday** sets 4th, Thursday, November, keeps the days before and after,
  and stores no preset name.
- A floating-holiday rule at a higher priority takes over from a lower
  November rule on its dates only, under spec 0009's active-rule policy.
