# Play Order Per Rule: One Collection In Two Shows

Status: Draft

## Problem

Real channels air a series two ways at once: first-run episodes in prime time,
and syndicated reruns in the daytime. kraziTV cannot express that on one
channel.

On 2026-12-22, twelve network-style channels were built on the owner's library
through the API. Feature rules with weekday and hour conditions divided each
day at priority 1, and holiday feature rules took over at priority 4. The USA
channel wanted _NCIS_ at random as daytime reruns and in episode order in prime
time, and _Monk_ in episode order in prime time and at random in the mornings.
Two limits blocked it:

| Limit                                                                                                                                     | Where it lives                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A collection or single item is a member of at most one programming source assignment per channel.                                         | [Spec 0004](0004-kraziplan.md) **Inputs, Blocks, And Materialization**; enforced by `findMemberAssigned` in `apps/server/src/programming-assignments/persistence/assignment-members.ts`, the batch create's `member_repeated` refusal, and the unique indexes `programming_assignment_members_channel_collection` and `_channel_item` from migration `021-source-assignments.ts`. |
| Playback mode belongs to the assignment. A rule source can replace the ordinary stretch and the marathon stretch, but not the play order. | [ADR 0009](../../../../adrs/0009-programming-blocks.md)'s 2026-10-14 amendment; [spec 0005](0005-recurring-programming-rules.md) **Rule-Specific Stretch Settings** ("Rules do not override playback mode or reset progress"); `RuleSource` in `packages/krazi-brain/src/krazi-plan/contracts.ts`.                                                                                |

The API refuses the second _NCIS_ show with `programming_member_assigned`. The
only workaround is one show named by several rules, so daytime reruns play in
the prime-time show's play order and use up its episodes.

## Goals

- One channel can air the same collection as two shows, each with its own play
  order, stretch setting, marathon setting, and rule participation.
- Two shows in different play orders keep separate places in the collection,
  so random daytime reruns never use up prime-time episodes.
- Nothing in kraziBrain changes. Progress, rotation, and rules keep their
  current contracts.
- The owner can tell the two shows apart everywhere a channel's shows are
  listed together.

## Non-goals

- Choosing the play order per rule. See **Decisions**.
- Separate places for two shows in the **same** play order. Two shows playing
  _NCIS_ in episode order share one place, as a show and a special already do.
  See **Open Questions**.
- Avoiding back-to-back airings of one collection through two shows. Repeat
  avoidance stays per show ([spec 0004](0004-kraziplan.md) **Shuffled
  Rounds**).
- Any change to a collection's own membership or saved order.

## Dependencies And Spec Boundary

Builds on [spec 0004](0004-kraziplan.md),
[spec 0005](0005-recurring-programming-rules.md),
[spec 0008](0008-channel-setup-ux.md), and
[spec 0009](0009-combined-programming-rules.md).
Supersedes one sentence of spec 0004's **Inputs, Blocks, And Materialization**
("A collection or single item is a member of at most one assignment on a
channel…") and one sentence of spec 0008's **Add shows** ("Collections and
items the lineup already plays are left out of the results…"). Everything
else in those specs is unchanged.

## Decisions

| Question                                                   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) a per-rule play order, (b) one collection in two shows | **(b) alone.** It removes a constraint instead of adding a setting. kraziBrain already rotates assignments by ID and keeps playback progress per channel, collection, and mode, so it needs no change.                                                                                                                                                                                                                                |
| Why not (a)                                                | A show's play order would depend on the hour, which the **Play order** column, **Up Next**, and **Restart from the beginning…** could no longer show as one value. It needs a rule-source column, a turn-terms change, metadata-order fingerprint scopes that read rule sources, and an amendment to ADR 0009 and spec 0005. Once (b) exists, (a) only saves the owner one extra show, so adding both gives two ways to do one thing. |
| Progress for two shows in different play orders            | Independent, as today: progress is keyed by channel, collection, and mode ([ADR 0009](../../../../adrs/0009-programming-blocks.md)).                                                                                                                                                                                                                                                                                                  |
| Progress for two shows in the same play order              | Shared, as today for every block sharing a channel, collection, and mode. **Restart from the beginning…** on either show restarts both, and its confirmation says so.                                                                                                                                                                                                                                                                 |
| A separate place per show                                  | Deferred. It needs a progress key with an assignment in it, an ADR 0009 amendment, and new reset and restoration rules. An owner who wants episode-order reruns behind the first run can play them from a second collection, such as a manual collection of earlier seasons, which has its own progress today.                                                                                                                        |
| Single items                                               | The same rule: a single item may be a member of several shows. It has no progress, so nothing is shared.                                                                                                                                                                                                                                                                                                                              |
| A member repeated within one show                          | Still refused, as the assignment body's `members must not repeat a collection or item` check does today.                                                                                                                                                                                                                                                                                                                              |
| Two shows that would read the same                         | The web app adds the play order after the name wherever the channel's shows are listed together: `NCIS (Random)` and `NCIS (Episode order)`. Naming either show removes the suffix.                                                                                                                                                                                                                                                   |

## User-Facing Behavior

### Adding the same collection again

**Add shows…** no longer hides collections and items the lineup already
plays. Such a result reads **Also in NCIS**, naming the show or shows that
play it, so the owner knows it is a second show and not a mistake. The
second page is unchanged: the owner picks its **Play order** and **Plays at a
time** as for any show.

A show's **Contents** tab stops marking another show's members as taken (`in
another show`). It still lists the show's own members once each.

### Telling two shows apart

When two shows on a channel would show the same name, because neither has a
**Name** and both play the same members, the lineup, the show's Properties
title, and the rule dialog's **What plays** list add the play order after the
name:

```text
Show                    Play order      At a time    Marathons    Rules
NCIS (Episode order)    Episode order   1 episode    —            Prime Time
NCIS (Random)           Random          2 episodes   —            Weekday Mornings     Rules only
```

Shows that still read the same, because they also share a play order, keep
their names; the owner tells them apart by giving one a **Name**.

### The first-run and rerun channel

For the USA channel:

1. Add _NCIS_ in **Episode order**, one episode at a time, and tick **Only air
   when a rule picks it**.
2. Add _NCIS_ again in **Random**, two episodes at a time, also rules-only.
3. The **Prime Time** rule ticks _NCIS (Episode order)_. The **Weekday
   Mornings** rule ticks _NCIS (Random)_.

Prime time walks the series in order. Mornings pick at random, never moving
prime time's place. Both shows can also play in normal rotation; then each
takes its own turn in a round, as any two shows do.

### Restarting a shared place

On **Up Next**, **Restart from the beginning…** (or **Reshuffle…**) asks
first, as today. When another show on the channel plays the same collection in
the same play order, the confirmation names it: "**NCIS Prime Time** shares
this place and starts over too."

## Technical Behavior

### Server

- `findMemberAssigned`, the `member_assigned` result, the batch create's
  `member_repeated` refusal, and the `programming_member_assigned` API error
  code are removed, with their web refusal words in
  `apps/web/src/http/refusal-words.ts`. The assignment body's existing
  within-show repeat check stays the only member check.
- Server queries that start from a collection already handle several
  assignments per channel and need no change. `findChannelsUsingCollection`
  (`media-collections/persistence/channels-using-collection.ts`) unions
  channel IDs, `listMetadataOrderedMembers`
  (`schedules/persistence/collection-progress.ts`) collapses rows by channel,
  collection, and mode, and catalog removal's in-use check
  (`catalog-removal/impact/removal-impact.ts`) sorts unique channel IDs. The
  implementing ticket adds a test for each with two shows sharing a
  collection.
- Progress reset (`writes/progress-reset.ts`) is unchanged: it resets the
  channel, collection, and mode of the show it is called on, which every show
  sharing them follows.

### kraziBrain

No change. `chooseTurn` rotates assignments by ID and `avoidRepeat` compares
assignment IDs, so two shows are two sources. Collection selection already
reads and advances playback progress by channel, collection, and mode, so two
shows in one mode continue one place, and two in different modes continue
two. Rule sources already reference assignments, so each rule picks the show
it means.

### Web

- `add-shows-dialog.tsx` stops filtering members the lineup plays and labels
  them **Also in** with the show names.
- `lineup-tab.tsx` stops passing other shows' members as `unavailable` to
  `ShowPropertiesDialog`.
- One helper beside `joinShowNames` in
  `apps/web/src/channels/lineup/picks/show-labels.ts` names a show within
  its channel, adding the play order label from `playbackModeLabel` when
  another show would read the same. The lineup's and
  the rules editor's two `showName` functions both use it.
- The progress-reset confirmation names other shows sharing the collection
  and mode, from the lineup it already has.

## Data Model Impact

- A migration drops the unique indexes
  `programming_assignment_members_channel_collection` and
  `programming_assignment_members_channel_item`, and creates unique indexes on
  `(assignment_id, media_collection_id)` and `(assignment_id, media_item_id)`,
  so the database still refuses a member repeated within one show.
- No new columns. No change to `channel_collection_progress`,
  `programming_rule_sources`, blocks, entries, or checkpoints.
- API: `POST /channels/:id/programming-assignments`, its batch, and `PATCH`
  stop returning `409 programming_member_assigned`.

## Architecture Boundaries

| Area              | Impact                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------- |
| Schedule          | None in policy. Two shows of one collection generate blocks and entries as any two shows do  |
| Playout timeline  | None; follows schedule entries                                                               |
| Channel state     | None                                                                                         |
| kraziBrain        | None. Rotation, progress keys, and rule resolution already treat each show as its own source |
| SignalPackager    | None                                                                                         |
| Provider adapters | None. Guide data names the program, not the show                                             |

The server drops a validation and two indexes. The web app shows collections
again in **Add shows…** and tells same-named shows apart.

**ADR check.** The chosen design keeps
[ADR 0009](../../../../adrs/0009-programming-blocks.md) intact: playback mode
stays on the assignment, and "blocks that share a channel, collection, and
mode share progress" is exactly the shared-place behavior above. The rejected
option (a) would have required amending ADR 0009's 2026-10-14 statement that
"playback mode belongs to the assignment". A later separate-place option
would require amending ADR 0009's progress clause ("Playback progress is
tracked per channel and collection… Blocks that share a channel, collection,
and mode share progress").

## Documentation Impact

In the implementing change:

- Add superseded-by notes to the spec 0004 and spec 0008 sentences named under
  **Dependencies And Spec Boundary**.
- Update `wiki/My-Channels.md` ("A collection or file can be in only one show
  per channel"), `wiki/How-Programming-Works.md` ("A collection can be in only
  one show per channel"), and `wiki/Wheels.md` ("anything already on another
  show is marked as taken").
- Add a "First runs and reruns" section to `wiki/Play-Order.md` with the USA
  example, saying that two shows in one play order share a place.
- Update `GLOSSARY.md`'s **Playback progress** to say separate shows, like
  separate blocks, of one collection and mode continue from each other.
- Add a plan ticket with its `**Status**` block, then run
  `npm run plan:status`.

## Open Questions

- Should a show be able to keep its own place, so episode-order reruns lag
  behind an episode-order first run of the same collection? This spec defers
  it: a second collection does the job today, and a per-show place changes the
  progress key ADR 0009 defines. Revisit if owners keep building rerun
  collections by hand.

## Acceptance Criteria

- A channel saves two shows whose only member is the same collection, in
  different play orders, through the single create, the batch create, and a
  `PATCH` that adds the collection to a second show.
- A channel saves a single media item as a member of two shows.
- A show whose members repeat a collection or item is still refused, and the
  database's per-show unique indexes refuse it too.
- Two shows playing one collection in **Episode order** and **Random** advance
  independently: generating a day of both leaves each mode's progress where its
  own show's entries put it.
- Two shows playing one collection in the same play order continue one place:
  each show's turn starts after the other's last pick.
- A rule naming one of the two shows airs only that show; its sources and
  settings never reach the other.
- Regeneration and fresh rebuilds restore each mode's progress from retained
  entries, with two shows sharing a collection, as with one.
- A membership change to the shared collection, or a metadata write that
  changes its episode order, regenerates the channel once, and both shows
  follow it. Deleting the collection is refused while either show plays it.
- **Add shows…** lists a collection already in the lineup with **Also in**
  naming its show; the Contents tab no longer marks it as in another show.
- Two unnamed shows of one collection read `NCIS (Episode order)` and
  `NCIS (Random)` in the lineup, their Properties titles, and the rule dialog;
  naming one removes the suffix from both.
- The restart confirmation on a show names every other show sharing its
  collection and play order.
- Equivalent configuration and catalog snapshots yield equivalent programming
  regardless of request order, restart, or generation chunk boundaries.
