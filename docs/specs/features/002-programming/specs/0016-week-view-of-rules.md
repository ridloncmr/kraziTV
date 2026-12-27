# Week View Of Programming Rules

Status: Draft

## Problem

Programming rules are configured one at a time, as a list. Nothing shows the
owner the shape of a channel's week: which rule programs Monday at 9 PM, where
two rules meet, and where neither applies.

On 2026-12-22, twelve network-style channels (USA, HBO, Sci-Fi, AMC, Fox
Kids, History, Discovery, The WB, ESPN, TV Land, Comedy Central, Fantasy) were
built on the owner's library through the API. Each needed 4 to 20 rules:
takeovers on weekday and time-window conditions for mornings, afternoons,
early evening, prime time on each weekday, and late night across midnight;
mix-ins for seasons; and priority-4 holiday takeovers. The regular lineup
covered the overnight hours. Two mistakes were silent:

| Mistake                                         | What happens, per [spec 0009](0009-combined-programming-rules.md)                    | What the owner sees          |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------- |
| Two same-priority takeovers whose hours overlap | They take turns together for the overlap                                             | Nothing until it airs        |
| An hour no rule covers by mistake               | The regular lineup programs it                                                       | Nothing until it airs        |
| A rule whose shows cannot air, or names none    | It is passed over; a lower priority or the regular lineup programs its hours instead | A note on one Preview turn   |
| A holiday at a higher priority                  | It takes over completely; every lower rule contributes nothing                       | Nothing until the day itself |

The build script had to carry its own overlap checker, because the product
had none. Checking the result in the product was no better:

- The schedule is materialized only `SCHEDULE_HORIZON_MS` (72 hours) ahead
  (`packages/krazi-brain/src/schedule/schedule-policy.ts`).
- `POST /channels/:id/schedule/generate` refuses a `through` more than
  `SCHEDULE_REQUEST_LIMIT_MS` (7 days) ahead
  (`apps/server/src/schedules/schedule-coverage.ts`).
- `GET /channels/:id/programming-preview` lists at most 50 turns
  (`apps/server/src/programming-assignments/routes/programming-preview-routes.ts`).

Checking a weekend meant extending coverage. Checking Christmas, weeks away,
was impossible. All of these answer "what will air", which depends on every
turn before it. The owner's question is simpler: which rule owns each hour.
That depends on configuration alone.

## Goals

- Show which rules, or the regular lineup, program every part of one
  calendar week, drawn as a grid of days and hours.
- Make overlaps visible: where takeovers share time, where mix-ins join, and
  which applicable rules a higher priority outranks.
- Make gaps visible: where the regular lineup programs, where a rule is
  passed over, and where nothing can air at all.
- Let the owner look at any week, and find the weeks that dated rules apply
  in.
- Compute ownership with kraziBrain's own rule decision, so the view can
  never disagree with generation about which rules are active.

## Non-goals

- Showing which programs will air. That is the Preview tab's and the Program
  Guide's job (see **Decisions**).
- Editing by dragging, resizing, or drawing on the grid. The grid opens a
  rule's existing Properties dialog.
- Drawing specials. Specials are exact, dated, and listed on the Specials
  tab and in the Program Guide; this view is about recurring rules.
- Showing program-boundary timing. Rules are checked between programs, so
  airtime under a rule starts at the first boundary after the rule begins;
  the grid draws the rule's own hours.
- Warning about likely mistakes by guessing intent, such as a short stretch
  of regular lineup between two takeovers. The grid shows it; the owner
  decides (see **Open Questions**).
- A separate view per priority, or a year view.

## Dependencies And Spec Boundary

Reads the rule model of [spec 0005](0005-recurring-programming-rules.md) as
amended by [spec 0009](0009-combined-programming-rules.md): active rules,
passed-over rules, and the programming timezone. Lives in the Channel
Properties window of [spec 0008](0008-channel-setup-ux.md).

Any new date condition, such as the floating holidays of
[spec 0011](0011-floating-holidays.md), appears here without change, because
this view evaluates rules only through kraziBrain's calendar functions.
Per-rule settings such as [spec 0012](0012-play-order-per-rule.md)'s play
order and [spec 0013](0013-marathon-chance-per-rule.md)'s marathon chance do
not change which rules are active, so they are not drawn.

[Spec 0017](0017-channel-templates.md) opens a channel started from a
template on this tab.

A channel's infomercial window takes precedence over every rule, so this tab
draws it. [Breaks and branding spec 0005](../../006-breaks-and-branding/specs/0005-infomercial-window.md#on-the-week-tab)
owns how it looks, what clicking it does, and how `describeRuleWeek` reports it.
It is built with this tab, or added to it by the infomercial work if this tab
comes first.

## Decisions

| Question                                    | Decision                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Configuration or materialized entries?      | Configuration. The view shows which rules are active at each instant from rules and lineup alone. It never reads, extends, or depends on schedule entries, so any week can be shown.                                                                                                                                                                                                          |
| Also show what would air at a chosen hour?  | No. Generation is sequential from the regeneration boundary, so what airs at an hour days away depends on every turn before it and changes with any edit or catalog scan. Answering would mean a schedule preview through that hour, past the 72-hour horizon and the 50-turn cap. Instead the details name the shows that take turns there. The Preview tab and Program Guide show programs. |
| Which week?                                 | One real calendar week, Sunday to Saturday in the programming timezone, starting at this week, with **Previous week**, **Next week**, and **This week**. Dated rules are evaluated on the real dates shown, so Christmas appears in Christmas week.                                                                                                                                           |
| How are dated rules outside the week found? | A **Not this week** list names every rule that applies nowhere in the shown week, with when it applies and **Show that week**, which jumps to the next week it does.                                                                                                                                                                                                                          |
| Usability                                   | As the catalog stands now. A rule whose shows have nothing schedulable is passed over in the view exactly as generation would pass it over today.                                                                                                                                                                                                                                             |
| Where it lives                              | A **Week** tab in Channel Properties, after **Rules**.                                                                                                                                                                                                                                                                                                                                        |
| Who computes it                             | kraziBrain describes the week, the server reads inputs and exposes it, the web app draws it.                                                                                                                                                                                                                                                                                                  |

## User-Facing Behavior

### The Week tab

Channel Properties gains a **Week** tab between **Rules** and **Specials**. It
is shown whenever **Rules** is.

The top of the tab reads:

> Which rule decides what plays at each hour of the week. Rules are checked
> between programs, so a program airing when a rule starts finishes first.
> Times are in _America/Chicago_, kraziTV's programming timezone.

Under it sit **Previous week**, the week's name (**Week of Dec 20, 2026**),
**Next week**, and **This week**, which is disabled on the current week.

The grid has seven columns, **Sun** to **Sat**, each headed with its date,
and a time axis from 12 AM to 12 AM. Each part of the week is drawn as one
block, positioned by its local start and end, to the minute. A rule whose
hours cross midnight is drawn where those hours fall: a Sunday 11 PM to
2 AM rule fills the end of Sunday and the start of Monday.

### Reading the grid

| What programs the time                         | Drawn as                                                                                                                | Label                                   |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| The regular lineup                             | The window's plain background                                                                                           | **Regular lineup**                      |
| One takeover rule                              | Filled in the rule's color                                                                                              | The rule's name                         |
| Two or more takeovers at the same priority     | Striped in each rule's color, with a **Shared** badge                                                                   | The names joined with `+`               |
| Mix-ins, with or without a takeover            | A bar in each mix-in's color down the block's left edge                                                                 | The block's label, then `+` each mix-in |
| A rule passed over because it cannot air       | A dashed outline over whatever plays instead, with an **Empty** or **Can't air** badge                                  | The passed-over rule's name             |
| The infomercial window                         | As [breaks and branding spec 0005](../../006-breaks-and-branding/specs/0005-infomercial-window.md#on-the-week-tab) says | **Infomercials**                        |
| Nothing, because the regular lineup cannot air | Hatched, with a **Nothing can air** badge                                                                               | **Nothing can air**                     |

Each rule's color comes from a fixed palette in saved rule order, so a rule
keeps its color from week to week. Colors are never the only signal: every
block has its label, and badges are words.

A summary line above the grid counts what needs a look in the shown week:

> This week: 2 shared stretches · 1 rule that can't air · 3 hrs with nothing
> to air · 32 hrs of regular lineup

A count of zero is left out. Clicking a count selects the first such block.

### Details

Clicking a block selects it, and the **Details** box under the grid says:

- When: **Monday 8:00 PM – 11:00 PM**.
- **Decided by**: each active rule with its priority and **Takes over** or
  **Mixes in**, or **Regular lineup**.
- **Takes turns**: the shows that take turns there, by lineup name.
- **Passed over**: each passed-over rule and why, in the Preview tab's words
  (**it names no shows**, **none of its shows can air**).
- **Also applies, but a higher priority takes over**: each outranked rule.

Each rule named in the box is a button that opens that rule's Properties.
Double-clicking a block, or pressing Enter on it, opens the Properties of its
first active rule, or of its passed-over rule when it has no active rule. A
regular-lineup block opens the **Lineup** tab. **Nothing can air** adds
**Add shows on the Lineup tab**.

### Other weeks and dated rules

**Not this week** lists, under the grid, every rule that applies nowhere in
the shown week, in saved rule order:

```text
Christmas Eve & Day    Every year, Dec 24 – Dec 25    [Show that week]
Fourth of July         Every year, Jul 4 – Jul 4      [Show that week]
Summer 2026 Reruns     Jun 1, 2026 – Aug 31, 2026     No dates ahead
```

**Show that week** moves to the next week, after the shown one, in which the
rule applies at least once. A rule that applies in no week within a year
after the shown one reads **No dates ahead**. The list is empty, and hidden,
on a channel whose rules all apply every week.

### Keeping it current

The tab reads the week each time it is shown and after any save in the same
Channel Properties window, as the Preview tab does. Looking at a week writes
nothing.

## Technical Behavior

### Describing a week in kraziBrain

`describeRuleWeek` in `packages/krazi-brain/src/krazi-plan/rules/rule-week.ts`,
beside `decideRule`, which it composes, takes the channel's rules,
assignments, a local date, and the programming timezone:

1. **Bounds.** The week starts at local midnight of the Sunday on or before
   the date and ends at local midnight of the next Sunday, both as UTC
   instants. A local midnight that a clock change skips is the day's first
   existing instant. The calendar code gains this local-to-UTC conversion
   beside `toLocalTime` in `packages/krazi-brain/src/calendar/local-time.ts`.
2. **Segments.** From the start, at instant `t`, call
   `decideRule(rules, assignments, t, timeZone)` for its `active`,
   `passedOver`, and `validUntil`. The outranked rules are the rules for which
   `appliesAt` holds at `t` that are neither active nor passed over. The
   shows are `ruleScope(active, assignments).eligible` that
   `isUsableAssignment` accepts. The segment ends at the earlier of
   `validUntil` and the week's end; repeat from there.
3. **Merge.** Adjacent segments with the same active, passed-over, and
   outranked rules and the same shows become one.
4. **Not this week.** For each rule in no segment's active, passed-over, or
   outranked set, step `nextApplicabilityChange` from the week's end until
   `appliesAt` holds, for at most 366 days. The first such instant is its
   `nextAppliesAt`; none is null.

```ts
interface RuleWeek {
  startsAt: number;
  endsAt: number;
  segments: WeekSegment[];
  /** Rules that apply nowhere in the week, in saved rule order. */
  notThisWeek: { ruleId: string; nextAppliesAt: number | null }[];
}

interface WeekSegment {
  startsAt: number;
  endsAt: number;
  /** Saved rule order; empty when the regular lineup programs the segment. */
  activeRuleIds: string[];
  passedOver: RuleSkip[];
  /** Applicable rules below the active priority. */
  outrankedRuleIds: string[];
  /** Usable assignments that take turns; empty means nothing can air. */
  showIds: string[];
}
```

Every boundary comes from `nextApplicabilityChange`, so segments split at
rule edges and timezone offset changes and nowhere else. The function
evaluates no calendar condition itself; a new date condition kind that
`appliesAt` and `nextApplicabilityChange` support appears without change. It
is pure and deterministic. A week holds a few hundred segments at most (each
rule changes at most three times a local day), so it needs no cache.

### The week route

`GET /channels/:id/programming-week?date=YYYY-MM-DD` returns the week holding
`date`, or the current week in the programming timezone when `date` is
omitted:

```json
{
  "programmingTimezone": "America/Chicago",
  "startsAt": "2026-12-20T06:00:00.000Z",
  "endsAt": "2026-12-27T06:00:00.000Z",
  "configurationRevision": 41,
  "segments": [
    {
      "startsAt": "2026-12-21T02:00:00.000Z",
      "endsAt": "2026-12-21T05:00:00.000Z",
      "activeRuleIds": ["rule-a"],
      "passedOver": [],
      "outrankedRuleIds": [],
      "showIds": ["assignment-1", "assignment-2"]
    }
  ],
  "notThisWeek": [
    { "ruleId": "rule-x", "nextAppliesAt": "2027-12-24T06:00:00.000Z" }
  ]
}
```

- The server reads the channel's rules and assignments, with the member
  schedulability `isUsableAssignment` needs, in one read transaction, through
  the loaders kraziPlan's inputs already use. It writes nothing and changes no
  revision.
- An unknown channel is a 404 `channel_not_found`. A `date` that is not a
  real `YYYY-MM-DD` date is a 400.
- `configurationRevision` lets the web tell a stale week from a current one,
  as the programming preview does.
- The route belongs with the rule routes in
  `apps/server/src/programming-rules/`. The implementing ticket regroups that
  folder by capability if the new file makes the source-layout rule require
  it.

### Drawing in the web app

The tab lives in `apps/web/src/channels/week/`. It converts each instant to
the programming timezone's wall clock with `Intl.DateTimeFormat` and the
returned `programmingTimezone`, never the browser's timezone, and places
blocks by local day and minute. It reuses `describeWhen` from
`apps/web/src/channels/rules/rule-words.ts` for **Not this week** and the
Preview tab's reason words from `apps/web/src/channels/preview/preview-words.ts`
for **Passed over**.

On a day a clock change shortens, the skipped local hour is hatched and
labeled **Clock skipped**. On a day it lengthens, the repeated local hour is
drawn once: its two occurrences have the same local time, so rules decide
both the same way.

Each block is a button whose accessible name says its day, hours, and label,
such as "Monday 8:00 PM to 11:00 PM: Monday Prime Time, takes over", in
day-then-time tab order. The tab and selection are desktop shell state and
never affect broadcast.

The tab is shown when the lineup has a show or the channel has a rule. This
replaces, for **Rules** and **Week**, spec 0008's rule that **Rules** needs a
show; **Preview** still needs one.

## Data Model Impact

None. No table, column, or migration. One read-only route is added.

## Architecture Boundaries

| Area              | Impact                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------ |
| Schedule          | None. Reads no schedule entry and extends no coverage; any week can be shown                                 |
| Playout timeline  | None                                                                                                         |
| Channel state     | None                                                                                                         |
| kraziBrain        | Owns `describeRuleWeek`, composed from `decideRule`, `ruleScope`, `appliesAt`, and `nextApplicabilityChange` |
| SignalPackager    | None                                                                                                         |
| Provider adapters | None. The week is configuration, never guide data; XMLTV still comes from schedule entries                   |

kraziBrain decides which rules are active. The server only loads inputs,
calls `describeRuleWeek`, and maps instants to ISO strings. The web app only
draws and words the result; it never evaluates a calendar condition or a
priority itself.

No accepted ADR is affected. [ADR 0003](../../../../adrs/0003-materialized-schedule-entries.md)
keeps schedule entries the authority for guide output; this view is not guide
output and says so.

## Documentation Impact

In the implementing change:

- `wiki/Rules.md`: a **Seeing the week** section for the Week tab, and
  replace the paragraph saying a rule weeks away shows up only once its day
  is near.
- `wiki/My-Channels.md`: add **Week** to the Channel Properties tab table and
  the tab-visibility sentence.
- `wiki/Scenario-Rules-Overlap.md`: point to the Week tab for checking
  priorities, in place of waiting for the Preview tab.
- Add a Week tab screenshot to `scripts/live-app/wiki-screenshots.mjs`, taken
  from the demo library.
- Add a superseded-by note to spec 0008's tab table for the Rules tab's
  visibility.
- `GLOSSARY.md`: add **Rule week**, **Week segment**, and **Outranked rule**.
- Add a plan ticket with its `**Status**` block, then run
  `npm run plan:status`.

## Open Questions

- Should the summary also count short stretches of regular lineup between
  two takeovers, say under an hour, as likely mistakes? This spec draws them
  but does not guess intent.
- Should specials be drawn as an overlay, since they take precedence over
  every rule? This spec leaves them to the Specials tab and Program Guide.

## Acceptance Criteria

- `describeRuleWeek` returns segments that tile the week from local Sunday
  midnight to the next, with no gap or overlap, in the programming timezone.
- For any instant in the week, the segment holding it has the same active and passed-over
  rules that `decideRule` returns at that instant, outside an infomercial window. A property test
  over random rule sets and instants checks this.
- Two same-priority takeovers with overlapping hours produce a segment for
  the overlap with both active; the Week tab draws it striped with a
  **Shared** badge and counts it in the summary.
- A higher-priority dated takeover produces segments where it alone is
  active and lower applicable rules are listed as outranked.
- A takeover naming no shows, or only shows that cannot air, is listed as
  passed over with its reason, and the segment's active rules and shows are
  those that program instead.
- A segment with no active rule and no usable regular show has empty
  `showIds`; the Week tab draws **Nothing can air**.
- A Sunday 11 PM to 2 AM rule is drawn from 11 PM Sunday to 2 AM Monday, and
  a Saturday 11 PM rule's hours after midnight fall outside the shown week.
- A week holding a clock change has correct UTC bounds, a hatched skipped
  hour or a single repeated hour, and no segment outside the week.
- A dated rule that does not apply in the shown week appears under **Not this
  week** with `nextAppliesAt` in the first week it applies; **Show that week**
  shows that week, where the rule is drawn. A one-off rule in the past reads
  **No dates ahead**.
- On a channel with an infomercial window, the week meets the Week tab criteria of
  [breaks and branding spec 0005](../../006-breaks-and-branding/specs/0005-infomercial-window.md#acceptance-criteria).
- The route returns the current week without `date`, the week holding a
  given date with it, 404 for an unknown channel, and 400 for an invalid
  date. Calling it writes nothing and changes no revision.
- The Week tab draws the same week for the same configuration regardless of
  the browser's timezone.
- Selecting a block shows its details; double-click or Enter opens the first
  active rule's Properties; a regular-lineup block opens the Lineup tab.
- **Week** and **Rules** appear when the lineup has a show or the channel has
  a rule; **Preview** still appears only with a show.
