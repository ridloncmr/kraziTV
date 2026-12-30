# Collection Playback Ordering

Status: Implemented

## Problem

Current chronological playback means saved collection order. Content metadata
introduces episode and release ordering that must not silently redefine that
behavior or overwrite users' saved membership order.

## Goals

- Distinguish saved order, metadata episode order, metadata release order, and random.
- Keep ordering a collection-sourced programming block choice.
- Preserve deterministic continuation as membership or metadata changes.
- Keep the existing random behavior and existing configurations compatible.

## Non-goals

- Source alternation, programming rules, clock reservations, or manual publishing.
- Watch-history integration, alternate provider episode-order schemes, or no-repeat shuffle.
- Changing a collection's saved order just because a channel selects metadata order.

## Dependencies And Spec Boundary

Metadata ordering depends on [content enrichment](0001-metadata-enrichment.md).
Saved-order and random operation do not. Ordering deserves its own contract because
single-source and multi-source channels share the same continuation problems.

## Established Behavior And Approved Policy

`chronological` currently walks persisted membership positions and wraps forever.
`random` uses a channel-and-collection seed and selection index, with replacement.
Progress is persisted per channel and collection, separately per current mode.

The ordering and identity-based continuation policies below are approved product decisions. [ADR 0009](../../../../adrs/0009-programming-blocks.md)'s progress contract was amended on 2026-10-13 to cover identity-based continuation for all ordered modes, including collection order, and per-mode progress; shared collection-progress ownership is unchanged.

## User-Facing Behavior

| Ordering         | Meaning                                                              |
| ---------------- | -------------------------------------------------------------------- |
| Collection order | Follow the collection's explicit saved membership order              |
| Episode order    | Follow accepted series, season, and episode metadata                 |
| Release order    | Follow accepted release dates or years                               |
| Random           | Use the existing reproducible selections, including possible repeats |

API playback modes are `chronological` (Collection order), `episode` (Episode order), `release` (Release order), and `random` (Random). Keep existing `chronological` and `random` values without a rename migration. Existing chronological configurations continue to select saved collection order; their continuation after changes follows the approved identity-based policy once the ADR is extended. Single-item blocks have no ordering control or progress.

The server provides an ordered preview that identifies unresolved metadata, series grouping, and duplicate files identifying the same episode. Different channels can consume the same collection with different ordering. Duplicate files remain independently selectable; the preview flags them without blocking playback or silently removing members. Users remove unwanted versions from the collection.

## Technical Behavior

### Resolving An Ordered View

Return an ordered projection of existing members; preserve saved membership rows. Episode order sorts identified series deterministically by normalized series identity, then season and episode. Normalized series identity is the effective TMDB series ID when the item has one; otherwise it is the effective series name, compared case-insensitively with surrounding and repeated whitespace collapsed. A series name the owner corrected away from the provider's series therefore groups by name, never by a guessed TMDB ID. Items without the required metadata follow resolved items in saved order. Resolve ties by saved membership position and stable media item identity.

Release order compares year first, then known month and day, without inventing missing values. Within the same year, year-only dates follow dates with a known month; within the same month, month-only dates follow dates with a known day. Items without a release year follow dated items in saved order. Equal release values and precision use the standard saved-position and media-identity tie-breakers.

Season zero sorts before season one. A multi-episode file sorts at its first identified episode and airs once as its complete file; ordering does not split files. Mixed-series collections group by normalized series identity, and the preview makes that grouping visible rather than presenting it as cross-series broadcast chronology. Cross-series interleaving belongs to a separate programming feature.

### Progress And Changes

Progress remains scoped to channel and collection, with independent continuation
for each ordering mode. Separate blocks using the same collection and mode share
continuation. Switching modes does not advance inactive modes.

For every ordered mode (`chronological`, `episode`, and `release`), store the last retained selected media identity and the consumed ordered position. On changed membership or effective ordering, continue after that identity in the new ordering, wrapping at the end. Whenever the channel regenerates, work that identity out again as the channel's latest program in that collection and mode that is still in the collection, or start from the beginning when there is none since the last progress reset. A program is still there when its own item is, or else another file of the same content: the same accepted series, season, and episode, or the same movie. With several such files, the first in saved order counts. Files whose facts do not say what they hold are only themselves, and a multi-episode file counts as its last episode (ADR 0009, amended 2026-12-29).

A manual collection in `chronological` mode is arranged by hand, so there another file counts only where it is next in line. Start from the latest program whose own file is still in the list, or from the top without one, and step forward, wrapping at the end and passing over files that cannot air, only over files of what aired after it, each a later airing than the one before. Resume after the last file reached. A copy anywhere else in the list airs again when the show gets to it, and a program not aired since stops the steps, so it airs next and copies that follow it air again. In a list that holds the same episode or movie in two files, swapping files can take the show back to replay several programs. In a list whose order was changed after its programs aired, swapping files can do the same.

This rule may replay or skip content after a substantial reorder; show the resulting upcoming selections rather than claiming to track an entire watched set.

Schedule entries retain enough selection information to restore progress after
deleting future entries. Persisted progress can be ahead of actual airing because
the horizon is materialized; restoration must use retained schedule decisions.

### Explicit Progress Reset

Offer a confirmed reset for the selected channel, collection, and playback mode. For ordered modes, reset starts at the beginning; for random, it resets the selection index while retaining the existing seed scope. Preserve the currently airing entry and regenerate future entries from the regeneration boundary using the reset progress, rather than restoring the previous continuation from retained entries. Other collections and inactive modes are unaffected.

The confirmation warns that future schedule entries will be regenerated and that every programming block on this channel sharing the collection and mode shares the reset. Show the resulting upcoming selections in the preview.

### Availability And Metadata Changes

Random keeps the existing seed scope, selection-index arithmetic, and availability
filtering. Source changes may change future picks, but unrelated collection
selections must not advance its index. All modes skip unschedulable media and loop
when at least one member is schedulable.

Metadata corrections affecting active ordering are scheduling input changes,
regenerated after the airing entry. A metadata change with no effective order or
membership change must not cause unnecessary regeneration.

Every metadata write counts: corrections, match choices, refreshes, lookup
retries, and scan enrichment. After the write, resolve the ordered view of each
collection containing a changed item and compare it with the view before the
write. Regenerate only channels whose programming blocks play that collection in
`episode` or `release` order, and only when that view changed. Metadata never
regenerates `chronological` or `random` playback, which do not read it.

## Data Model Impact

Extend playback mode validation, block settings, per-collection progress, and entry
selection bookkeeping. Migrate existing configurations without changing their
selected ordering. Keep saved collection membership separate from resolved views;
do not add a separate progress store per generated block.

## Architecture Boundaries

| Area              | Impact                                                         |
| ----------------- | -------------------------------------------------------------- |
| Schedule          | New ordering projections and restorable selection bookkeeping  |
| Playout timeline  | Consumes the resulting entries without choosing ordering       |
| Channel state     | Remains derived; current airing is preserved                   |
| kraziBrain        | Owns ordering, selection, continuation, and restoration policy |
| SignalPackager    | No changes                                                     |
| Provider adapters | Supply no ordering policy; normalized facts only               |

Server repositories assemble typed facts and persist decisions. The programming
editor renders backend previews. Reuse existing selection and restoration seams.

## Open Questions

None. [ADR 0009](../../../../adrs/0009-programming-blocks.md) was amended on 2026-10-13 to cover identity-based continuation and per-mode progress, and on 2026-12-29 for items that leave a collection or the catalog and files swapped for others of the same content.

## Acceptance Criteria

- Existing chronological channels retain saved-order playback after migration.
- One collection can air in saved order on one channel and episode order on another.
- Metadata ordering never rewrites saved collection positions.
- Missing metadata and tied values produce stable, explained ordering.
- Episode order groups series by normalized identity, puts season zero before season one, and airs each multi-episode file once at its first identified episode.
- Release order respects date precision, places less precise values after more precise values within the same year or month, and puts undated items last.
- Duplicate episode files remain selectable and are flagged in the preview without blocking playback.
- A collection resumes after other collections air, without consuming their progress.
- Mode changes preserve each inactive mode's continuation.
- Membership or effective ordering changes in every ordered mode resume after the channel's latest program still in the collection, or from the beginning without one. Excluding, restoring, deleting, or scanning back files, with or without the show having programs scheduled ahead, neither skips nor repeats a program that stays while the order of what stays is kept. Regenerating again changes nothing.
- Swapping files for other files of the same episodes or movies keeps the show's place, whether the new files are cataloged before or after the old ones are deleted and purged. An automatic folder collection, which is in path order, needs the new paths to sort where the old ones did; otherwise the show goes on from where the copy sorts, and one that sorts last starts it over.
- In a manual collection in saved order, swapped files keep the show's place in the old files' places, at the end of the list, or in front, and when moved to the old places later. Copies put behind a program the show has not aired since are the exception: that program airs next, and they air again. So are a list that holds the same episode or movie twice and one rearranged after it aired, where the show can go back and replay several programs.
- Converting an automatic collection whose files were swapped keeps the show's place, unless the swap also brought a program the show never had before the one it aired last.
- Chunked generation, restart, and regeneration restore equivalent selections.
- Confirmed progress reset affects only the selected channel, collection, and mode, preserves current airing, and regenerates future entries from reset progress for every block sharing that progress.
- Reset confirmation warns about future regeneration and shared blocks; the preview shows the resulting upcoming selections.
- Random still permits repeats and never calls unseeded randomness.
- Every nonempty schedulable ordering loops indefinitely and preserves current airing.
