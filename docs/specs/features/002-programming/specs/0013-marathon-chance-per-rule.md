# Marathon Chance Per Rule

Status: Draft

## Problem

A channel has one **Marathons** setting: a chance per round and a number of
ordinary rounds between marathons, stored in
`channel_programming_settings.marathon_chance_percent` and
`marathon_min_ordinary_rounds`. [Spec 0004](0004-kraziplan.md) says channel
configuration owns them, [spec 0005](0005-recurring-programming-rules.md)
says every rule shares them, and [spec 0008](0008-channel-setup-ux.md)
deliberately exposes one channel-wide **Marathons** control.

Real channels marathon at some hours and not others. On 2026-12-22, twelve
network-style channels were built on the owner's library through the API,
with feature rules whose weekday and hour conditions divide the day. The USA
channel wanted surprise marathons late at night in its **Late Night Sitcoms**
rule, and none in prime time. It got a 15% chance with a three-round gap
everywhere, because a rule can change only a show's marathon _length_:

| What a rule can do today                                                                                        | What it cannot do                                             |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Keep, turn off (**None while this rule applies**), or replace a show's marathon length (`RuleSource.marathon`). | Change how often a round gets a marathon while it applies.    |
| Turn off every show's marathons in prime time, one show at a time.                                              | Turn marathons on at night while the channel leaves them off. |
|                                                                                                                 | Change the gap between marathons.                             |

Several channels faked marathons instead, with feature rules such as
**Sunday Marathon** that give their shows a longer ordinary stretch for a
whole afternoon.

## Goals

- A rule can set its own **Marathons** setting, chance and gap, which applies
  while the rule is active.
- A rule that sets nothing keeps the channel's setting, so existing rules and
  channels program exactly as before.
- Marathons still cannot happen back to back by moving from one rule's hours
  to another's: the cooldown count stays channel-wide.
- The owner sets it with the same presets as the channel's control.

## Non-goals

- A marathon chance per show or per rule source. A per-show chance is source
  weighting, which spec 0005 excludes.
- Separate cooldown counts per rule or rotation context.
- Guaranteed or scheduled marathons. A fixed marathon at a fixed time is a
  reservation ([spec 0006](0006-clock-anchored-blocks.md)) or a feature rule
  with a longer stretch, as today.
- Changing how a marathon's length is chosen or validated.

## Dependencies And Spec Boundary

Builds on [spec 0004](0004-kraziplan.md) **Stretch Size And Marathon
Selection**, [spec 0005](0005-recurring-programming-rules.md) **Rotation
Participation**, and [spec 0009](0009-combined-programming-rules.md)'s active
rules. Supersedes these statements, and nothing else in them:

| Spec | Statement                                                                                                                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0004 | "Channel configuration owns marathon chance and cooldown"; "share channel-wide marathon chance and cooldown policy"; the round-creation roll "using the channel's configured 0–100% probability". |
| 0005 | "Channel-wide marathon chance and cooldown still apply"; "generated marathon chance and cooldown are channel-wide under spec 0004".                                                               |
| 0008 | The goal "Configure marathons in one place" and the **Marathons control**'s "one channel-wide control": the channel's control stays, and a rule may replace it while the rule is active.          |

The cooldown count stays channel-wide, so spec 0004's "switching contexts
cannot reset cooldown" holds unchanged.

## Decisions

| Question                                                 | Decision                                                                                                                                                                                                                      |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per time of day or per rule?                             | Per rule. A part of the day is already a rule with hours, so no new object is needed.                                                                                                                                         |
| Chance only, or chance and gap?                          | Both, as one **Marathons** setting with the channel's presets. **Occasional** and **Frequent** each mean a chance and a gap; a rule offering only the chance would give the owner presets that mean something else on a rule. |
| Default                                                  | Unset: the rule follows the channel's setting.                                                                                                                                                                                |
| Which setting applies at an instant                      | The first active rule, in saved rule order, that sets one; otherwise the channel's. Settings are never merged, as spec 0009 does for a show's stretch settings. Lower priorities contribute nothing.                          |
| Join rules                                               | May set it too. While only join rules are active, rounds formed in the `default` context use the first one's setting.                                                                                                         |
| Cooldown count                                           | Stays one channel-wide count, `ordinaryRoundsSinceMarathon`. Only the threshold it is compared with varies. A per-context count would let a change of rules produce two marathons in a row.                                   |
| When the setting is read                                 | Where it is read today: at round creation, for the cooldown check and the one chance roll, and when the round's opportunity turn starts, for the cooldown check again.                                                        |
| An opportunity whose turn starts where marathons are off | Discarded without replacement, like any lost opportunity. A turn starts a marathon only if the setting in effect at its start has a chance above zero. This also applies to the channel's own setting.                        |

## User-Facing Behavior

### On the rule

The rule dialog's **What plays** tab gains, below the list of shows, one
control:

| **Marathons while this rule applies** | Chance each round | Ordinary rounds in between |
| ------------------------------------- | ----------------- | -------------------------- |
| **As set for the channel**            | the channel's     | the channel's              |
| **Off**                               | Never             |                            |
| **Occasional**                        | 1 in 10           | 2                          |
| **Frequent**                          | 1 in 4            | 1                          |
| **Custom…**                           | Your chance       | Your gap                   |

New rules start at **As set for the channel**. **Custom…** opens the same
window dialog as the channel's control. The control is disabled, with the hint
**None of these shows can marathon.**, while no ticked show can marathon under
the rule, as the channel's is while no show can.

The hint under it reads:

> While this rule applies, this replaces the channel's Marathons setting. If
> rules with the same priority overlap, the first one in the list that sets
> marathons decides.

The per-show **Marathons** choice above it (**As set in the lineup**, **None
while this rule applies**, **Choose a marathon length**) is unchanged: it
says which shows can marathon and how long; the new control says how often.

### The late-night example

The USA channel sets its lineup's **Marathons** to **Off**, and its **Late
Night Sitcoms** rule (feature, Sunday through Thursday, 11:00 PM to 2:00 AM)
to **Frequent**. Late at night a round has a 1-in-4 chance that one of its
marathon-capable sitcoms runs long. In prime time and through the day, no marathon starts.

### The lineup

A marathon-capable show's **Marathons** cell reads `up to 3 hrs (off)` only
when the channel's marathons are off **and** no rule naming the show turns
them on. The show's Properties notice **Marathons are off for this channel.**
follows the same condition.

## Technical Behavior

### kraziBrain

- `ProgrammingRule` in `packages/krazi-brain/src/krazi-plan/contracts.ts`
  gains `marathons: MarathonSettings | null`; null follows the channel.
  `MarathonSettings`' comment stops saying it is shared by every rotation
  context.
- A new `effectiveMarathons(active, channel)` in
  `krazi-plan/rules/rule-settings.ts`, beside `applyRuleSettings` and
  `findNamingRule`, returns the first non-null `marathons` among the active
  rules, which `decideRule` already orders by saved rule order, or the
  channel's.
- `generate-programming.ts` passes
  `effectiveMarathons(decision.active, options.marathons)` to `chooseTurn`
  instead of `options.marathons`. The decision is already made for the
  instant the turn starts, so round creation and the opportunity start check
  read the setting in effect then.
- In `rotation/rotation.ts`, `chooseTurn`'s opportunity start check also
  requires `marathons.chancePercent > 0`.
- `drawOpportunity`, `cooldownPermits`, and `closeRound` in
  `rotation/marathons.ts` are unchanged. The `marathon_chance` roll's key
  depends on the round, not the chance, so changing a setting moves only the
  threshold and stays deterministic.
- `turnTerms` is unchanged: a marathon setting never ends a started turn. A
  rule edit regenerates from the regeneration boundary as today. Rounds
  restored from retained checkpoints keep their drawn opportunities; rounds
  formed after the boundary roll with the new setting.
- The schedule preview and reservation preview call the same generation, so
  they show what generation will do.

### Server

- The rule body in `apps/server/src/programming-rules/rule-routes.ts` gains
  `marathonSettings: { marathonChancePercent, marathonMinOrdinaryRounds } |
null`, default null, and the API returns it. Its schema is the channel
  route's `settingsBody` from
  `programming-assignments/routes/marathon-settings-routes.ts`, moved to
  `http/request-schemas.ts` beside `stretchField` so both routes share it.
- `rule-repository.ts` and `rule-rows.ts` save and load it, and
  `loadProgrammingRules` passes it to kraziBrain.
- A rule write already advances the configuration revision and regenerates
  through `ruleChange`; nothing changes there.

### Web

- `rules/rule-shows-field.tsx` (or the **What plays** tab in
  `rules/rule-dialog.tsx`) adds the control. Its presets come from
  `lineup/marathons-control.tsx`'s `PRESETS`, exported for both, plus **As set
  for the channel** for null.
- The lineup's `(off)` suffix and the Properties notice read the channel
  setting and the rules naming the show.

## Data Model Impact

- A migration adds `programming_rules.marathon_chance_percent` and
  `marathon_min_ordinary_rounds`, both nullable integers, set together, with
  the channel columns' ranges: 0 to 100, and 0 or more. Existing rows stay
  null and follow the channel.
- No change to `channel_programming_settings`, blocks, checkpoints, or
  `programming_rule_sources`. The cooldown count stays in the checkpoint's
  `ordinaryRoundsSinceMarathon`.
- API: rule create, `PATCH`, and list carry `marathonSettings`.

## Architecture Boundaries

| Area              | Impact                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| Schedule          | Marathon turns follow the active rules' setting; covered windows and regeneration boundaries unchanged |
| Playout timeline  | None; follows schedule entries                                                                         |
| Channel state     | None                                                                                                   |
| kraziBrain        | Owns which setting is in effect, the round-creation roll, and the start check                          |
| SignalPackager    | None                                                                                                   |
| Provider adapters | None                                                                                                   |

The server stores and validates the setting; the web app offers presets and
never decides scheduling.

**ADR check.** No accepted ADR states who owns marathon chance or cooldown;
[ADR 0009](../../../../adrs/0009-programming-blocks.md) mentions marathons only
as an example. This spec changes implemented-spec policy (specs 0004, 0005,
and 0008), not an accepted architecture decision.

## Documentation Impact

In the implementing change:

- Add superseded-by notes to the statements listed under **Dependencies And
  Spec Boundary**.
- Update `wiki/Marathons.md`'s **Marathons and rules** section, and the
  **What plays** paragraph of `wiki/Rules.md`, with the new control.
- Mention the per-rule setting in `wiki/Scenario-Late-Night.md`.
- Update `GLOSSARY.md`: **Marathon** says My Channels labels the channel's
  marathon chance and cooldown **Marathons**; add that a rule's are labelled
  **Marathons while this rule applies**.
- Add a plan ticket with its `**Status**` block, then run
  `npm run plan:status`.

## Open Questions

- Should the **Preview** tab name the rule whose setting made a turn a
  marathon? This spec records nothing new on blocks; the preview already
  marks marathon turns and names the rule that chose each turn.

## Acceptance Criteria

- A rule with no marathon setting programs exactly as before, and existing
  rules migrate with none.
- With the channel at 0% and a feature rule at 100% with a gap of 0, every
  round formed while the rule is active holds an opportunity, and no round
  formed outside it does.
- With the channel at 100% and a feature rule at **Off**, no marathon starts
  while the rule is active.
- Two active rules at one priority that both set marathons use the first in
  saved rule order; a lower-priority rule's setting is never used.
- A join rule's setting applies to rounds formed in the `default` context
  while it is active.
- The cooldown count carries across rotation contexts: a marathon under one
  rule blocks a marathon under another until the setting in effect there
  allows it.
- An opportunity drawn in a round whose turn starts where the setting in
  effect is **Off** is discarded without a reroll, including after the
  channel's own setting changes to **Off**.
- Changing only a rule's marathon setting ends no started turn; rounds formed
  after the regeneration boundary use the new setting.
- The API accepts `marathonSettings` with the channel route's ranges, rejects
  others, and returns it on list.
- The rule dialog offers **As set for the channel**, **Off**, **Occasional**,
  **Frequent**, and **Custom…**, disabled while no ticked show can marathon.
- The lineup reads `(off)` only when neither the channel nor a rule naming
  the show turns marathons on.
- Equivalent configuration and catalog snapshots yield equivalent programming
  regardless of request order, restart, or generation chunk boundaries.
