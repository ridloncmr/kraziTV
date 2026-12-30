# 0009 Programming Blocks Between Channels and Schedule Entries

## Status

Accepted. Amended on 2026-10-13: ordered playback modes resume
after the last media item they selected, falling back to its recorded position
when that item has left the collection, and every playback mode keeps its own
progress. See
[programming spec 0003](../specs/features/002-programming/specs/0003-playback-ordering.md).

Amended on 2026-10-14: extension step 3 has arrived. A channel's programming
configuration is its **programming source assignments**, which hold the
members (collections or single items), the playback mode, and the stretch
settings; playback mode belongs to the assignment. A programming block is
now one generated kraziPlan turn: it records the member that took the turn,
its mode, its resolved size, and the rotation checkpoint from before it, and
it stays as history, like an entry, with its assignment and source
references set null when they are deleted. The one-block MVP constraint is
gone. kraziPlan returns blocks and the entries they air for the server to
persist; it never persists either itself. Editing generated blocks (step 5)
is now the job of programming overrides. See
[programming spec 0004](../specs/features/002-programming/specs/0004-kraziplan.md).

Amended on 2026-10-16: extension step 4 arrives without a guide grid. A
reservation's block is a programming block that names its reservation, and
ADR 0003's gap-repair, regeneration-boundary, and revision rules no longer
apply unchanged: [ADR 0014](0014-planned-filler-coverage.md) extends them for
planned filler.

Amended on 2026-10-16: extension step 5 arrives as reservations the owner
creates. Creating, editing, or cancelling one regenerates ordinary programming
from the regeneration boundary like any other input change, instead of
replacing only the edited block's own entries. Its fixed range moves no other
reservation and never the airing item, and regeneration restores the progress
that deleted decisions consumed, so no second schedule is stored beneath it.
Saving after a preview publishes; there are no drafts. See
[programming spec 0007](../specs/features/002-programming/specs/0007-manual-programming.md).

Amended on 2026-11-06: a random collection's seed also counts that channel's
progress resets for it, so each **Reshuffle…** starts a new order that still
repeats for the same inputs; a count of 0 keeps the earlier seed. See
[release-polish decision 19](../specs/features/004-release-polish/README.md).

Amended on 2026-12-29: whenever a channel regenerates, each ordered mode of
each collection it has played resumes after the channel's latest program in
that collection and mode that is still in the collection, or from the beginning
when there is none since its last progress reset. A program is still there when
its own item is, or else another file of the same content: the same accepted
series, season, and episode, or the same movie. An owner who swaps files for
better copies therefore keeps the show's place, whichever copy is cataloged or
deleted first. A purge deletes the old item and its entries, so it records what
each show aired of them by content. Files whose facts do not say what they hold
are only themselves. A file of several episodes counts as its last one, since a
program that ended earlier has not aired all of it.

A manual collection played in its saved order is arranged by hand, so a copy can
stand anywhere in it, and one added at the end would take the show back to the
start of the list. There the show starts from its latest program whose own file is
still in the list, or from the top without one since the last progress reset, and
steps forward only over other files of what it aired after that program, each a
later airing than the one before. The steps wrap at the end of the list and pass
over files that cannot air. The show resumes after the last file they reach, or
after the program it started from when they reach none.

Every other order goes straight to the file of the latest program, because it is
sorted, and a copy sorts where the old file did. Stepping would be wrong there:
a swap that also brings an earlier episode the show never had would stop the
steps at that episode and replay everything after it. The limits of the two are:

- In a list arranged by hand, a copy that is not next in line airs again when
  the show gets to it. A program the show has not aired since the one it started
  from stops the steps, so it airs next, and copies that follow it air again.
  With no aired file left in the list, that can be near the top. A collection
  converted to manual follows this from its next regeneration.
- In a list arranged by hand that holds the same episode or movie in two files,
  swapping files can take the show back to replay several programs.
- In a list arranged by hand whose order was changed after its programs aired,
  swapping files can take the show back in the same way.
- An automatic folder collection is in path order. Swapped copies keep the show's
  place there only when their paths sort where the old files' did. Otherwise the
  show goes on from where the copy sorts, and one that sorts last starts it over.

This replaces the recorded position as the fallback for an item that left: once
items leave a list, their old position numbers skip programs or repeat them. It
is worked out for every collection, not only those that lose scheduled programs,
because an item can leave or return while nothing of the show is ahead. A list
replaced with other content therefore starts from the beginning. See
[programming spec 0003](../specs/features/002-programming/specs/0003-playback-ordering.md).

## Context

kraziTV's end state is a TV programming scheduler. A user assigns collections to
a channel, kraziBrain generates programming automatically, and the user can then
open any stretch of that programming, such as a four-hour Office marathon, to
change how it plays, shorten it, or replace what follows.

The accepted MVP specs model programming as two fields on the channel:
`mediaCollectionId` and `playbackMode`. Schedule generation turns those fields
directly into schedule entries. That shape cannot express the end state:

- A channel can play only one collection in one mode. "The Office in order,
  Workaholics shuffled" on one channel is impossible.
- There is no persisted unit of programming a user can open and edit.
- Random selection derives from one channel-wide seed and the channel-wide
  sequence number. Once several collections share a channel, each one's
  selections would depend on what the others aired, and editing one stretch
  would reshuffle the rest.
- Chronological progress is implicitly channel-wide. After a Workaholics
  stretch, The Office should resume at its next episode rather than at a
  position derived from unrelated airings.

Moving playback mode onto the media collection does not help. A collection
answers what can be selected (ADR 0006), so the same collection should be
playable in order on one channel and shuffled on another, and a channel would
still be limited to a single collection.

The MVP must stay small, but storing programming in the channel-field shape
would force table rewrites and regeneration-policy changes when the scheduler
grows.

## Decision

kraziTV introduces the **programming block** as the persisted unit of
programming between a channel and its schedule entries.

```text
Catalog -> Media collections -> Programming blocks -> Schedule entries -> Playout timeline
   |                            (per channel; what      (guide authority,
   `---- single media item ---> to play and how)        ADR 0003)
```

- A **channel** is a broadcast identity only: number, name, and enabled state.
  It carries no collection or playback-mode fields.
- A **programming block** belongs to one channel and selects exactly one
  source: a media collection or a single media item. A single movie or special
  does not need a one-item collection. A collection source also selects a
  playback mode; playback mode belongs to the block, not to the channel or the
  collection. A single-item source has no playback mode and no playback
  progress.
- **Schedule entries** are materialized from programming blocks. Each entry
  records the programming block that produced it. Entries remain the guide
  authority, and every ADR 0003 policy (horizon, regeneration boundary, gap
  repair, transactional mutation, schedule revision) applies unchanged.
- **Playback progress is tracked per channel and collection**, not per channel.
  Chronological position and the random selection index advance only when that
  collection airs on that channel, so separate stretches of the same collection
  continue where the last one left off. Each schedule entry records the
  collection position or selection index it consumed, so regeneration restores
  progress from the entries it keeps instead of replaying process state.
- **Each playback mode keeps its own progress** within a channel and
  collection. Blocks that share a channel, collection, and mode share progress;
  switching a block's mode never advances another mode.
- **Ordered modes continue by identity.** Collection order (`chronological`),
  episode order, and release order each record the last media item they
  selected and the ordered position it held. When membership or the effective
  order changes, selection resumes after that item in the new order, wrapping
  at the end. If the item has left the collection, the 2026-12-29 amendment says
  which program or other file takes its place. Position alone is not enough once
  orders can change under a running channel: it would silently skip or replay
  content the identity still locates. Content may still replay or skip after a
  large reorder; kraziTV shows the upcoming selections rather than tracking a
  watched set.
- Random selection stays deterministic: it derives from a seed scoped to the
  channel and collection plus that collection's selection index.
- How a collection was built (manually today; automatically or by rule later)
  is invisible to blocks and channels. A collection is always consumed as an
  ordered list of media items.

### MVP Constraint

The MVP allows exactly one programming block per channel. That block covers all
time and loops its source, which reproduces today's specified behavior in the
new shape. A channel with no block, or whose block's source has no schedulable
media, is unschedulable and reports so instead of producing entries. The block
source is persisted as an explicit either/or (collection or media item) so
further source kinds can be added without reshaping existing rows.

### Planned Extension Path

Each step adds data and logic without rewriting the MVP model:

1. Metadata enrichment after probe, through the catalog scanner's existing
   post-probe extension seam.
2. Automatic and rule-based collections that populate the same ordered
   membership.
3. Several blocks per channel, generated by **kraziPlan**, the automatic
   programming generator inside kraziBrain, from the collections assigned to
   the channel. kraziPlan writes programming blocks; it never writes schedule
   entries directly.
4. Clock-anchored blocks on a guide grid, together with filler.
5. User overrides: editing a block's mode or length and placing media or blocks
   by hand. Saved overrides take precedence over generated blocks; regenerating
   an edited block replaces only its own future entries and never the airing
   one.

## Alternatives Considered

| Option                                       | Outcome                                                                                       |
| -------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Keep collection and mode on the channel      | Rejected. Cannot mix collections or modes and leaves no editable unit of programming.         |
| Put playback mode on the media collection    | Rejected. Couples "what" with "how", forces duplicate collections, and keeps one collection.  |
| Build kraziPlan and multiple blocks into MVP | Deferred. Adds alternation, grid, and override policy before the core playout loop is proven. |

## Consequences

- Spec 0003 narrows to channel identity, the channel lifecycle including
  administrative runtime shutdown, and media collections.
- Spec 0004 owns the single MVP programming block, per-channel-and-collection
  playback progress, and the programming block reference on schedule entries.
  Its channel-wide seed and sequence-derived selection change accordingly; the
  channel-wide `sequenceNumber` remains for ordering and uniqueness.
- Spec 0008 moves source (collection or media item) and playback-mode
  selection from the channel form to the channel's programming block.
- The glossary gains **Programming block**, redefines **Playback mode** as a
  block setting, and lists **kraziPlan** and **Automatic collection** as
  planned terms.
- ADR 0003 is unchanged. ADR 0006 is refined: programming blocks, rather than
  channels, reference media collections.
- Programming spec 0003 adds episode and release order, identity-based
  continuation, and an explicit per-mode progress reset. Existing
  `chronological` and `random` values keep their names and their selected
  order; `chronological` gains identity-based continuation.
- The MVP carries one extra table and one extra form step compared with channel
  fields, in exchange for avoiding a schema and regeneration-policy rewrite when
  multi-block programming arrives.
