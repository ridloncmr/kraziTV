# Channel Templates And Duplicate Rules

Status: Draft

## Problem

A network-style channel is the same rules over and over. On 2026-12-22,
twelve such channels were built on the owner's library through the API, from
a script of channel definitions. Almost every channel repeated one shape:

| Rules                     | Days               | Hours        |
| ------------------------- | ------------------ | ------------ |
| Mornings                  | Monday to Friday   | 6 AM – 12 PM |
| Afternoons                | Monday to Friday   | 12 PM – 6 PM |
| Early evening             | Monday to Friday   | 6 PM – 8 PM  |
| Prime time, one per night | Each day           | 8 PM – 11 PM |
| Late night                | Sunday to Thursday | 11 PM – 2 AM |
| Weekend late night        | Friday, Saturday   | 11 PM – 2 AM |
| Weekend mornings          | Saturday, Sunday   | 8 AM – 12 PM |
| Weekend afternoons        | Saturday, Sunday   | 12 PM – 8 PM |

The script was a template language the product lacks. In the product, the
same channel costs a first-time owner far more:

- Every rule is typed in from nothing: name, behavior, priority, days, and
  hours, then shows. Seven prime-time rules differing only by day are seven
  full dialogs.
- A rule must name at least one show (`sources` is `.min(1)` in
  `apps/server/src/programming-rules/rule-routes.ts`, and the rule dialog
  says **Check at least one.**). The owner cannot lay out the week first and
  fill it in later.
- A rule picks only from shows already on the lineup, and **Add shows…**
  adds every show in normal rotation ([spec 0008](0008-channel-setup-ux.md)).
  A show meant for one rule's hours needs its own Properties opened to tick
  **Only air when a rule picks it**. The HBO channel alone has 21 such shows.

The owner's goal is a fast, visible payoff for a first-time, non-technical
owner. Typing 14 rules before anything looks like a channel is the opposite.

## Goals

- Start a channel with a network-style week of rules already laid out, in
  one choice when creating it.
- Fill a rule with new shows in one dialog, so that they air only under that
  rule.
- Copy a rule to make a similar one, such as the next night's prime time.
- Add no scheduling policy: a template's output is ordinary programming
  rules, and kraziBrain treats them as it treats any rule.

## Non-goals

- Owner-saved templates, a template library, or importing and sharing
  templates (see **Open Questions**).
- Linked templates, where editing a template changes the channels made from
  it.
- Templates that choose shows, play orders, per-sitting settings, or
  marathons. A template lays out hours only.
- Copying a whole channel, or copying rules between channels.
- A multi-page wizard, a guide-grid editor, or dragging shows onto the grid.
- Exact start times. A rule's hours are checked between programs; specials
  start exactly.

## Dependencies And Spec Boundary

Builds on programming rules ([spec 0005](0005-recurring-programming-rules.md)
as amended by [spec 0009](0009-combined-programming-rules.md)), the Add shows
dialog and Channel Properties of [spec 0008](0008-channel-setup-ux.md), and
the **Week** tab of [spec 0016](0016-week-view-of-rules.md), which shows a
template's rules and fills them. Until spec 0016 is built, a templated
channel opens on **Rules** instead, and the actions below that spec 0016
places in the Week tab's details are reached from **Rules** alone.

**Duplicate…** copies a rule's whole saved body, so per-rule settings that
[spec 0012](0012-play-order-per-rule.md) (play order) and
[spec 0013](0013-marathon-chance-per-rule.md) (marathon chance) add are
copied with no further change. **Add shows to this rule…** offers what Add
shows offers; if spec 0012 lets one collection play in two shows on a
channel, it follows.

## Decisions

| Question                       | Decision                                                                                                    | Why                                                                                                                                                                                                                 |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Built-in or owner-saved?       | Built-in only. One to start: **A network-style week**.                                                      | Saved templates need storage, naming, and a manager, and their shows are per-channel assignments that do not carry across. One good template, plus **Duplicate…**, covers the need seen.                            |
| Applied how?                   | Once, by copying ordinary rules. No link to the template remains.                                           | KISS. The rules are the owner's to rename, move, and delete; nothing changes them later.                                                                                                                            |
| Where offered?                 | **New channel…**, as a **Start with** choice.                                                               | That is when the owner is deciding what the channel is. Applying a template to an existing channel is an open question.                                                                                             |
| Rules that name no shows       | Allowed. An empty rule plays nothing and is passed over, so whatever plays without it programs its hours.   | The state already exists: deleting a rule's last show leaves it empty, and kraziBrain passes it over as `no_sources`. Allowing it lets the week be laid out first and filled in any order, visible on the Week tab. |
| Collect shows before creating? | No. The template creates empty rules; the owner fills them afterward.                                       | Fourteen pages of picking before anything exists is the cost this spec removes. Every rule can be filled, or left empty, later.                                                                                     |
| How are rules filled?          | **Add shows to this rule…** adds new shows, **Rules only**, to one rule in one request.                     | The rule-only show is the common case for a rule's hours, and it currently needs a Properties visit per show.                                                                                                       |
| Template behavior and priority | Take over the channel, priority 3.                                                                          | Priority 3 is where new rules start, so a mix-in the owner adds later mixes in, and a holiday at 4 takes over, as the priority hint describes.                                                                      |
| Duplicate a rule               | In this spec, web only: **Duplicate…** opens **New rule** filled from the rule. Nothing saves until **OK**. | The existing create route already does the work; the dialog is where the owner changes the day.                                                                                                                     |
| One dialog or a wizard?        | One choice in **New channel**.                                                                              | The template has no options. A wizard page would only describe it.                                                                                                                                                  |

## User-Facing Behavior

### Starting a channel from a template

**New channel…** keeps its number and name fields and adds **Start with**:

| Choice                   | Result                                                                                                          |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **An empty channel**     | The default. The channel is created alone, as today, and opens on **Lineup**.                                   |
| **A network-style week** | The channel is created with the template's 14 rules, all empty, and opens on **Week**, where they are laid out. |

Beside **A network-style week**, the dialog reads:

> Mornings, afternoons, prime time every night, late night, and weekends,
> each a rule you fill with shows. Whatever you leave empty, and the hours
> overnight, play the channel's regular lineup.

**Create channel** creates it. The template's rules:

| Rule                  | Days                    | Hours        |
| --------------------- | ----------------------- | ------------ |
| Weekday Mornings      | Mon, Tue, Wed, Thu, Fri | 6 AM – 12 PM |
| Weekday Afternoons    | Mon, Tue, Wed, Thu, Fri | 12 PM – 6 PM |
| Weekday Early Evening | Mon, Tue, Wed, Thu, Fri | 6 PM – 8 PM  |
| Sunday Prime Time     | Sun                     | 8 PM – 11 PM |
| Monday Prime Time     | Mon                     | 8 PM – 11 PM |
| Tuesday Prime Time    | Tue                     | 8 PM – 11 PM |
| Wednesday Prime Time  | Wed                     | 8 PM – 11 PM |
| Thursday Prime Time   | Thu                     | 8 PM – 11 PM |
| Friday Prime Time     | Fri                     | 8 PM – 11 PM |
| Saturday Prime Time   | Sat                     | 8 PM – 11 PM |
| Late Night            | Sun, Mon, Tue, Wed, Thu | 11 PM – 2 AM |
| Weekend Late Night    | Fri, Sat                | 11 PM – 2 AM |
| Weekend Mornings      | Sat, Sun                | 8 AM – 12 PM |
| Weekend Afternoons    | Sat, Sun                | 12 PM – 8 PM |

Every rule takes over the channel at priority 3, on any date. No two of them
overlap. The regular lineup programs weekdays 2 AM – 6 AM and weekends 2 AM –
8 AM, 32 hours a week, and every hour of an empty rule.

A templated channel has no shows until the owner adds them, so the Week tab
first shows every hour as **Nothing can air**, with each rule's name outlined
over it and badged **Empty**. That is the to-do list: fill rules, and add
regular shows on **Lineup** for the overnight hours.

### Empty rules

Any rule may name no shows, whether it came from a template, the owner
saved it that way, or its last show was removed.

- The rule dialog's **What plays** tab replaces **Check at least one.** with:

  > Nothing checked. Until something is, this rule plays nothing and the
  > channel plays as if it did not exist.

  **OK** saves it.

- The Rules list's **Plays** column reads **Nothing yet**.
- The Week tab outlines its hours and badges them **Empty**; the Preview tab
  explains it as it already does (**passed over a rule: it names no shows**).

### Adding shows to a rule

**Add shows to this rule…** is offered in the Rules tab's row menu and
button row, for the selected rule, and in the Week tab's **Details** for each
rule it names. It opens the Add shows dialog of spec 0008, titled **Add shows
to Monday Prime Time**, unchanged apart from:

- Every show it adds airs only when a rule picks it: its **Only air when a
  rule picks it** is ticked, and the lineup badges it **Rules only**.
- Every show it adds is checked in this rule, with its marathons and how much
  plays at a time **As set in the lineup**.
- Its first page says so: "These shows air only during Monday Prime Time
  and any other rule you add them to."

**Add** creates the shows and adds them to the rule in one request, all or
nothing, and closes the dialog. On failure nothing is added and the dialog
keeps its choices, as Add shows does.

Shows already on the lineup are left out of its results, as in Add shows.
To put one of them in a rule, tick it on the rule's **What plays** tab, as
today.

### Duplicating a rule

**Duplicate…** is offered in the Rules tab's row menu and button row, for the
selected rule. It opens the rule dialog titled **New rule**, filled with
every setting of the rule: behavior, priority, dates, days, hours, and each
show with its own settings. The name is **Copy of** and the rule's name,
shortened to the 80-character limit.

The owner changes what differs, such as **Days**, and clicks **OK**, which
creates the copy as **New rule…** does. **Cancel** creates nothing. The copy
goes last in saved order, so among rules of its priority it is listed last,
and a show it shares with the original takes its settings from the original
([spec 0009](0009-combined-programming-rules.md)).

## Technical Behavior

### Templates are web data

The template is a constant in `apps/web/src/channels/templates/`: a name, the
words shown beside it, and its rule bodies, each a create body with
`sources: []`. No template table, route, or server type exists; the server
validates template rules exactly as it validates any rule, as spec 0008's
per-sitting presets are web data that the server validates. A web test
checks the template's rules against the shared calendar check and that no
two of them overlap.

### Rules may name no shows

`ruleBody` in `apps/server/src/programming-rules/rule-routes.ts` drops
`.min(1)` from `sources`; its no-repeat refinement stays. kraziBrain is
unchanged: `decideRule` in
`packages/krazi-brain/src/krazi-plan/rules/active-rules.ts` already reports a
rule with no sources as passed over with reason `no_sources`. An empty rule
therefore never changes the turn terms `ruleChange` compares, so creating one
ends no started turn.

### Creating rules in one request

`POST /channels/:id/programming-rules/batch` takes `{ rules: RuleSettings[] }`
(one or more) and validates each as the single create does. It writes them
in one transaction under write authority, appended to saved order in request
order, wrapped in `ruleChange` so that it regenerates once and the
configuration and schedule revisions advance as one write. Any invalid rule
rejects the whole request, naming its index. It mirrors spec 0008's
`POST /channels/:id/programming-assignments/batch`.

**New channel** sends `POST /channels`, then, for a template, the batch. If
the batch fails, the channel already exists as an empty channel; its
Properties window opens on **Rules** with the error "The channel was
created, but the template's rules were not added:" and the reason. The
template's data is fixed, so this happens only on a server fault.

### Adding shows to a rule in one request

`POST /channels/:id/programming-rules/:ruleId/shows` takes the assignment
batch's body, `{ assignments: AssignmentSettings[] }`. In one transaction
under write authority it creates the assignments as the assignment batch
does, reusing its validation and repository write, then appends each to the
rule's sources with inherited settings, in request order. It is wrapped in
`ruleChange`, so a started turn ends only when the change alters its terms,
and it regenerates once. The web sends `participation: "rule_only"`; the
server saves what it is sent.

| Failure                            | Response                                                 |
| ---------------------------------- | -------------------------------------------------------- |
| Unknown channel                    | 404 `channel_not_found`                                  |
| Unknown rule, or another channel's | 404 `programming_rule_not_found`                         |
| An invalid assignment              | 400 naming its index, as the assignment batch does       |
| An invalid effective stretch pair  | 400 `programming_rule_stretch_invalid`, as rule saves do |

Nothing is written on any failure.

### Duplicate is web only

**Duplicate…** builds the rule dialog's draft from the saved rule, as
**Properties** does, then posts it to the existing create route. No server
change.

### Where the web code lives

The template constant lives in `apps/web/src/channels/templates/`. **Start
with** is in `apps/web/src/channels/identity/create-channel-dialog.tsx`.
**Duplicate…** and **Add shows to this rule…** are in
`apps/web/src/channels/rules/`, and the latter reuses
`apps/web/src/channels/lineup/add-shows-dialog.tsx` with the rule as an
option, not a copy of the dialog. Tab visibility follows spec 0016: **Rules**
and **Week** show when the lineup has a show or the channel has a rule.

## Data Model Impact

None. `programming_rule_sources` already allows a rule with no rows, because
deleting an assignment cascades to its rule sources
(`apps/server/src/database/migrations/024-programming-rules.ts`). No
migration.

API changes:

- A rule's `sources` may be empty on create and update.
- `POST /channels/:id/programming-rules/batch`.
- `POST /channels/:id/programming-rules/:ruleId/shows`.

## Architecture Boundaries

| Area              | Impact                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| Schedule          | No new policy. Empty rules change no programming; filling a rule regenerates as any rule edit does |
| Playout timeline  | None                                                                                               |
| Channel state     | None                                                                                               |
| kraziBrain        | None. Already passes over a rule with no sources; template rules are ordinary rules                |
| SignalPackager    | None                                                                                               |
| Provider adapters | None                                                                                               |

The web app owns the template's content and wording, as it owns per-sitting
presets; it never decides scheduling. The server validates every rule and
owns the two batch writes. kraziBrain decides what the rules do.

No accepted ADR is affected. The batch writes take write authority as every
schedule mutation does, and regenerate from the regeneration boundary under
[ADR 0003](../../../../adrs/0003-materialized-schedule-entries.md) and
[ADR 0009](../../../../adrs/0009-programming-blocks.md).

## Documentation Impact

In the implementing change:

- `wiki/My-Channels.md`: **Start with** under **Creating a channel**.
- `wiki/Rules.md`: empty rules, **Add shows to this rule…**, and
  **Duplicate…**.
- A new `wiki/Scenario-Network-Week.md`, "Build a network-style channel",
  walking from **A network-style week** to a filled week, linked from
  `wiki/Scenarios.md` and `wiki/_Sidebar.md`, with screenshots from the demo
  library added to `scripts/live-app/wiki-screenshots.mjs`.
- `GLOSSARY.md`: add **Channel template** and **Empty rule**.
- Add a plan ticket with its `**Status**` block, then run
  `npm run plan:status`.

## Open Questions

- Should an existing channel's Rules tab offer **Add rules from a
  template…**? The rules would sit beside the channel's own, and the Week tab
  would show any overlap.
- Which built-in templates come next? Candidates seen in the 2026-12-22
  channels: a kids' network (weekday mornings, after school, Saturday
  morning) and a movie channel (a nightly feature).
- Should owners save a channel's rules as a template, or copy rules from
  another channel? Rules name per-channel shows, so either needs a way to
  map shows across channels.
- Should **Add shows to this rule…** also list shows already on the lineup,
  so one dialog fills a rule completely?

## Acceptance Criteria

- **New channel…** offers **Start with**, defaulting to **An empty
  channel**, which behaves as today.
- **A network-style week** creates the channel and the 14 template rules,
  each a takeover at priority 3 with any date, the days and hours listed,
  and no shows, in the listed order; the channel opens on **Week**.
- No two template rules overlap, and the regular lineup programs exactly
  weekdays 2 AM – 6 AM and weekends 2 AM – 8 AM when every rule is filled.
- The rule routes accept `sources: []` on create and update; a rule with no
  shows is passed over as `no_sources`, and creating or editing one ends no
  started turn.
- The rule dialog saves a rule with nothing checked and shows the empty-rule
  hint; the Rules list reads **Nothing yet** for it.
- `POST …/programming-rules/batch` creates every rule or none, in request
  order after existing rules, regenerates once, advances each revision once,
  and names the rejected rule's index.
- **Add shows to this rule…** creates every picked show as **Rules only**,
  checked in the rule with inherited settings, in one request that writes
  everything or nothing and regenerates once; a failure leaves the dialog
  open with its choices.
- `POST …/programming-rules/:ruleId/shows` returns 404 for an unknown or
  another channel's rule and 400 naming the index of an invalid assignment,
  writing nothing in either case.
- **Duplicate…** opens **New rule** filled with every setting of the rule
  and the name **Copy of** plus its name within 80 characters; **OK**
  creates a new rule last in saved order; **Cancel** creates nothing.
- A failed template batch after the channel is created leaves the empty
  channel and opens it on **Rules** with the error.
