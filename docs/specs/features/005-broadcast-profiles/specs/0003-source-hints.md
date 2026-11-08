# Source Hints

Status: Draft

## Problem

Source facts ([spec 0001](0001-source-facts.md)) come from the file, and
files lie or stay silent. A DVD rip can carry no interlacing flag and
defeat the detector on a quiet sample; a 4:3 show can be stored inside a
16:9 frame with black bars baked into the picture, so kraziMorph
([spec 0002](0002-broadcast-profile.md)) sees widescreen and the owner
sees a small picture in a frame of bars; a damaged file can make the
encoder misbehave while its facts look fine. When Auto is wrong there is
no way to tell it, and telling it one Rugrats episode at a time would be
no way at all.

## Goals

- Let the owner state a fact about one file that wins over the probe until
  cleared: interlaced or not, the picture's real shape, or "play it safe".
- Apply the same hint to every episode of a series or every member of a
  collection in one action, so a rip batch is fixed once.
- Keep hints on the item, so the same file behaves the same on every
  channel and in every collection.
- Show in Media Library which files carry hints.

## Non-goals

- A stored per-collection or per-series settings layer. The bulk action
  writes item hints; a file added to the series later gets none until the
  owner applies again. Whether that needs a series-level default is an
  open question below.
- Hints about encoding choices such as quality or size. Those are the
  channel's broadcast profile.
- Cropping to arbitrary rectangles. The shape hint names an aspect and
  kraziMorph crops centered to it.

## Dependencies And Spec Boundary

Mirrors the correction pattern of
[programming spec 0001](../../002-programming/specs/0001-metadata-enrichment.md):
an owner value per fact that wins over the provider's until cleared and
survives every scan. Feeds kraziMorph in [spec 0002](0002-broadcast-profile.md)
as one more input; the plan's rules are unchanged except that a hint
replaces the matching fact before they run.

## Vocabulary

| Term            | Meaning                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Source hint** | An owner's value for one source fact kraziTV cannot read reliably, stored per media item, winning over the probe until cleared. |

## User-Facing Behavior

**Details…** in Media Library gains **Playback hints…** beside
**Correct details…**, opening a window dialog:

| Hint              | Choices, default first                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| **Interlacing**   | **As detected**; **Interlaced**; **Progressive**.                                                              |
| **Picture shape** | **As the file says**; **4:3 inside black bars**; **16:9 inside black bars**.                                   |
| **Play it safe**  | Unticked; ticked means "use the channel's fixed picture settings for this file, no cropping or deinterlacing". |

Under the hints, an **Apply to** choice: **This file**, **Every episode of
<series>** when the file is a matched episode, and **Every file in
<collection>** for each collection it belongs to. OK writes the hints to
every file chosen and says how many it changed. A hint set to its default
clears the stored value for those files.

- The **File** section of details shows a hinted fact as
  `interlaced (your hint)`.
- The **Details** filter section gains **Playback hints by you**.
- Nothing else in Media Library changes.

## Technical Behavior

### Persistence

A `media_item_source_hints` table, one row per hinted item:

| Column                     | Values                                |
| -------------------------- | ------------------------------------- |
| `media_item_id`            | primary key, references `media_items` |
| `interlaced`               | `1`, `0`, or null for no hint         |
| `shape`                    | `4:3`, `16:9`, or null                |
| `play_safe`                | `0` or `1`                            |
| `created_at`, `updated_at` |                                       |

A row with every hint at its default is deleted. Catalog removal and purge
remove the row with the item. Scans never touch it.

### API

- `GET /media-items/:id` returns `sourceHints` or null.
- `PUT /media-items/:id/source-hints` sets one item's hints.
- `POST /media-items/source-hints/batch` with `{ hints, target }` where
  `target` is `{ kind: "items", mediaItemIds }`,
  `{ kind: "series", tmdbId }`, or `{ kind: "collection", mediaCollectionId }`,
  answering the count written. A series target writes to every cataloged
  episode matched to that series, an automatic collection target to its
  current members.

### Plan input

`PlayoutMedia` carries `sourceHints` beside `sourceFacts`, through the
playout item onto the signal item. Before kraziMorph's rules run, a hint
replaces its fact: `interlaced` overrides the field order with source
`hint`; `shape` sets a crop to that aspect, centered, before any scale,
and the display size used for the native canvas is the cropped one;
`play_safe` makes the plan the channel's fixed canvas with no crop and no
deinterlacing, as if size mode were `fixed`. Each adds its reason:
`{ rule: "hint"; hint: "interlaced" | "shape" | "play_safe" }`.

## Data Model Impact

- New table `media_item_source_hints`.
- Playout and signal items gain `sourceHints`.

## Architecture Boundaries

| Area              | Impact                                                  |
| ----------------- | ------------------------------------------------------- |
| Schedule          | None.                                                   |
| Playout timeline  | Pass-through field.                                     |
| Channel state     | None.                                                   |
| kraziBrain        | Pass-through. No decision.                              |
| SignalPackager    | kraziMorph applies hints before its rules.              |
| Provider adapters | None.                                                   |
| Web app           | The hints dialog, the details line, and one filter row. |

## Open Questions

1. Does a later-added episode need to inherit a series-wide hint? If the
   bulk action proves not enough, a `series_source_hints` default keyed by
   TMDB series is the cleaner second layer; a collection is not.
2. Should **Play it safe** also skip native frame rate? Proposed yes: safe
   means today's packaging for that file.

## Acceptance Criteria

- Hints persist, clear on defaults, and die with the item.
- The batch endpoint writes to a series' episodes and a collection's
  members and reports the count.
- `planPackaging` tests cover each hint overriding its fact, the crop
  changing the native canvas, and `play_safe` producing the fixed plan,
  each with its reason.
- The real-FFmpeg suite crops a generated 16:9 fixture with baked-in bars
  to 4:3 and a capture frame has no bars.
- The dialog, details line, and filter row match the words above, and the
  wiki's Media Library page documents them.
