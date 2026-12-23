# Shuffled Random Playback

Status: Draft

## Problem

[Spec 0003](0003-playback-ordering.md) and [ADR 0009](../../../../adrs/0009-programming-blocks.md)
define the `random` playback mode as independent draws: each pick hashes the
collection seed with a selection index, with replacement. Owners choosing
**Random** expect a shuffle. They get a jukebox that can play the same thing
twice in a row.

Episode collections hide this, because a repeat among hundreds of episodes is
rare and hard to notice. Movie collections expose it. On 2026-12-22, eleven
network-style channels were built on the owner's library. A channel whose only
default source was a 39-film collection scheduled _Rounders_ twice in a row,
then _American Psycho_ twice, then _Out of Sight_ three times in a row, all in
one day. The hash is fair: across 180,000 draws its back-to-back repeat rate
matched 1/n for n = 17, 39, 51, and 93. The behavior is the policy, not a bug.

| Collection size | Back-to-back repeat, about once every | Members aired in n picks |
| --------------- | ------------------------------------- | ------------------------ |
| 17              | 17 picks                              | about 64%                |
| 39              | 39 picks (about 4 days of films)      | about 63%                |
| 93              | 93 picks                              | about 63%                |

The workaround used on those channels was to save each manual collection in a
shuffled order and play it in **Collection order**. It cannot help automatic
collections such as a Christmas movie tag, and it fixes the order forever.

## Goals

- **Random** plays every schedulable member once before any member plays
  again. One full pass is a shuffle cycle.
- Each shuffle cycle has its own order.
- With two or more schedulable members, the same member never plays twice in
  a row, including across a shuffle-cycle boundary.
- Picks stay deterministic and reproducible, so the **Up Next** tab shows the
  real upcoming picks and regeneration restores progress from retained entries.
- Adding, removing, or losing a member mid-cycle never makes an
  already-played member play again in that cycle, and never skips a member
  that stays schedulable.
- **Reshuffle…** keeps its meaning: a new order from a fresh start.

## Non-goals

- A new playback mode. `random` keeps its API value and its **Random** label.
- Repeat avoidance across collections. A film in two collections that both
  play on one channel can still air close together.
- A minimum gap between a member's last play in one cycle and its play in the
  next, beyond never playing twice in a row.
- Keeping multi-part episodes together.
- An ordered view for random. **Up Next** keeps showing upcoming picks from
  the schedule preview.
- Changing kraziPlan's shuffled rounds of sources, or any ordered mode.
- Avoiding a repeat of the airing item by the first pick after a reshuffle or
  after upgrading. That is a one-time 1-in-n chance.

## Decisions

| Decision                                        | Why                                                                                                                                                                    |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Change `random`, do not add a mode              | An owner choosing **Random** means "shuffle". A fifth play order that differs only by repeats adds a choice no first-time owner can make well.                         |
| Order each cycle by a per-member hash key       | A key depends only on seed, cycle, and media identity, so adding or removing a member leaves every other member's relative order alone. Shuffling positions would not. |
| Track progress by identity: cycle and last pick | Matches the ordered modes' identity-based continuation in ADR 0009, and restores from the latest kept entry the same way.                                              |
| Restart existing random progress at cycle 0     | Old selection indexes have no meaning in a shuffle cycle. Materialized entries keep airing unchanged; only picks generated after the upgrade follow the new policy.    |

## User-Facing Behavior

The **Play order** choice is unchanged. The meaning of **Random** changes:

| Play order | What it does                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Random** | Plays everything in the collection once, in a shuffled order, then shuffles again. Nothing repeats until everything has played. |

- A 39-film collection plays 39 different films before any film plays again.
- A collection with two schedulable members alternates. A collection with one
  repeats it.
- **Up Next** lists the upcoming picks, as today.
- **Reshuffle…** discards the rest of the current cycle and starts a new
  shuffle. Whatever is airing finishes first, as today.
- Separate shows or rules playing the same collection in **Random** on one
  channel share one cycle, as they share progress today.

## Technical Behavior

### Cycle order

The collection seed is unchanged: `deriveCollectionSeed(channelSeed,
collectionId, resetCount)`. For shuffle cycle `c` (starting at 0), each
schedulable member `m` has the raw key
`hash32("shuffle:" + collectionSeed + ":" + c + ":" + m.mediaItemId)`. A
cycle's raw order sorts schedulable members by raw key, with ties broken by
media item ID.

**Boundary rule.** When the first member of cycle `c + 1`'s raw order is the
last member of cycle `c`'s raw order, swap the first two members' keys in
cycle `c + 1`. With three or more members, a swap never changes a cycle's last
member, so comparing raw orders is exact and needs no state. With exactly two
schedulable members, every cycle uses cycle 0's order, so they alternate.

The effective key is the raw key after any swap. Every pick computes keys from
the seed, the cycle, and the current schedulable members alone.

### Selecting the next pick

Random progress is `{ cycle, lastMediaItemId }`.

1. With no last pick, play the member with the lowest effective key in
   `cycle`.
2. Otherwise compute the last pick's effective key in `cycle` from its media
   item ID. This works even after it left the collection. Play the schedulable
   member with the smallest effective key greater than it.
3. If none remains, move to `cycle + 1` and play its lowest effective key.

Unschedulable members are skipped, as today. A member that becomes schedulable
mid-cycle plays this cycle if its key falls after the last pick, otherwise
next cycle. A change that alters which member is first or last near a
boundary can replay or skip one member once. This matches spec 0003's
accepted limit for ordered modes after a reorder.

### Entries, restoration, and reset

- Each random schedule entry records its cycle in `playbackIndex`. Its media
  item ID is already recorded.
- Regeneration restores random progress the way ordered modes do: from the
  latest kept entry of that collection and mode,
  `{ cycle: playbackIndex, lastMediaItemId: mediaItemId }`. It no longer
  rewinds to the earliest deleted selection index. Reset scoping
  (`followsReset`, reset counts) is unchanged.
- A progress reset increments the reset count, which changes the seed, and
  sets progress to `{ cycle: 0, lastMediaItemId: null }`.
- Generation, the schedule preview, and regeneration share one selection
  function, so **Up Next** shows exactly what generation will air.

## Data Model Impact

- `channel_collection_progress`: random rows store the cycle and the last
  media item. A migration replaces the check that requires
  `last_media_item_id is null` for random rows. It either reuses
  `next_selection_index` as the cycle or renames it; the implementing ticket
  chooses.
- The migration sets every random row to cycle 0 with no last pick. It sets
  `playback_index` to null on existing random schedule entries, so restoration
  never reads an old selection index as a cycle. Entries keep airing as
  materialized.
- `schedule_entries.playback_index` means the shuffle cycle for random
  entries. The API's `playbackIndex` field keeps its name.
- No new tables. Collection membership and saved order are untouched.

## Architecture Boundaries

| Area              | Impact                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| Schedule          | Random entries pick by shuffle cycle; covered windows and regeneration boundaries are unchanged |
| Playout timeline  | None; follows schedule entries                                                                  |
| Channel state     | None                                                                                            |
| kraziBrain        | Owns cycle order, the boundary rule, selection, and restoration                                 |
| SignalPackager    | None                                                                                            |
| Provider adapters | None                                                                                            |

The server owns the migration and progress persistence. The web app changes no
behavior; only the wiki wording changes.

**ADR conflict.** Accepted [ADR 0009](../../../../adrs/0009-programming-blocks.md)
states that random selection "derives from a seed scoped to the channel and
collection plus that collection's selection index". This spec replaces the
selection index with a shuffle cycle and an identity. Accepting this spec
requires amending ADR 0009's random clause, and its 2026-11-06 amendment, in
the same change.

## Documentation Impact

In the implementing change:

- Amend ADR 0009 as above.
- Add a superseded-by note to spec 0003's random rows and its
  **Availability And Metadata Changes** random sentence.
- Update `GLOSSARY.md`: **Playback mode** (random), **Playback progress**
  (random's cycle and last pick instead of a selection index), and
  **Progress reset** (a reset starts a new shuffle).
- Update `wiki/Play-Order.md`: the **Random** row and the paragraph saying
  **Random** draws from a fixed sequence.
- Add a plan ticket with its `**Status**` block, then run
  `npm run plan:status`.

## Open Questions

- Should the owner-facing label become **Shuffle**? This spec keeps **Random**
  because **Reshuffle…** already reads naturally beside it, and renaming a
  label owners know has a cost.

## Acceptance Criteria

- From fresh progress, n consecutive picks from n schedulable members play
  each member exactly once.
- A property test over many seeds, sizes 2 to 60, and 20 cycles finds no
  member twice within a cycle and no member twice in a row.
- With two members, picks alternate in every cycle. With one, it repeats.
- The same seed, cycle, and membership give the same picks. Consecutive
  cycles of three or more members usually differ in order.
- Adding a member mid-cycle never replays a member already played that cycle.
  The new member plays this cycle if its key is after the last pick, otherwise
  next cycle.
- Removing a member, or making it unschedulable, mid-cycle neither replays nor
  skips any remaining member.
- Regenerating from a boundary restores progress from the latest kept entry.
  Regenerating twice with unchanged inputs produces identical entries.
- **Reshuffle…** changes the seed and starts cycle 0. The following picks form
  a full cycle.
- Two shows or rules playing the same collection in **Random** on one channel
  continue one shared cycle.
- After the migration, existing random progress starts at cycle 0, existing
  entries are unchanged and still air, and restoration ignores their old
  indexes.
- **Up Next** lists the same picks generation then materializes.
