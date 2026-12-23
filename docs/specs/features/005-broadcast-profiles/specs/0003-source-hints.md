# Source Hints

Status: Implemented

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
  owner applies again.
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

| Hint              | Choices, default first                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Interlacing**   | **As detected**; **Interlaced**; **Progressive**.                                                                   |
| **Picture shape** | **As the file says**; **4:3 inside black bars**; **16:9 inside black bars**.                                        |
| **Play it safe**  | Unticked; ticked means the file airs in the channel's full 16:9 frame at 30 fps, with no cropping or deinterlacing. |

Under the hints, an **Apply to** choice: **This file**, **Every episode of
<series>** when the file is a matched episode, and **Every file in
<collection>** for each collection it belongs to. OK writes the hints to
every file chosen and says how many it changed. A hint set to its default
clears the stored value for those files, so applying to a series or
collection replaces every hint those files had; the dialog says so when
either is chosen. Saved hints apply the next time kraziTV starts playing the
file; what is on the air is unchanged.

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
- `GET /media-items/:id/source-hint-targets` returns
  `{ series: { tmdbId, name, itemCount } | null, collections: [{ id, name, itemCount }] }`,
  which fills the **Apply to** choice.
- `POST /media-items/source-hints/batch` with `{ hints, target }` where
  `target` is `{ kind: "series", tmdbId }` or `{ kind: "collection", mediaCollectionId }`,
  answering the count written. A series target writes to every cataloged
  episode matched to that series, an automatic collection target to its
  current members.

### Plan input

`PlayoutMedia` carries `sourceHints` beside `sourceFacts`, through the
playout item onto the signal item. kraziMorph applies them in this order:

1. **`play_safe`** plans the item as if size mode were `fixed`: the ceiling's
   16:9 canvas, 30 fps, no crop, no deinterlacing. It ignores the other hints
   and the channel's interlacing setting.
2. **`shape`** crops to that aspect, centered, after deinterlacing and before
   any scale. `4:3` crops the sides of a wider display size and `16:9` crops
   the top and bottom of a taller one; a file already at or past that aspect
   is not cropped. The native canvas is worked out from the cropped size.
   `PackagingPlan` gains `crop: { width, height } | null`, in stored pixels.
   With unknown facts the hint does nothing, since there is no size to crop.
3. **`interlaced`** replaces the field order, known or not. It decides under
   `when_needed`. **Progressive** also wins over **Always fix**, since the
   owner spoke about this file; **Leave as is** still turns deinterlacing off
   for the whole channel.

Reasons: `play_safe` and `shape` add
`{ rule: "hint"; hint: "play_safe" | "shape" }`, a progressive hint that stops
a deinterlace adds `{ rule: "hint"; hint: "progressive" }`, and an interlaced
hint uses spec 0002's `{ rule: "deinterlace"; because: "hint" }`.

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

None.

Decided on 2026-12-23: an episode added later does not inherit a series' hints
in 1.1, and **Play it safe** includes the 30 fps frame rate, because safe means
1.0's packaging for that file.

Recorded on 2026-12-23, three cases the text above did not cover, as they
behave:

- A shape hint also crops when the channel airs one fixed picture size. The
  cropped picture is then fitted to that size.
- A picture the scan could not read still shows its hint, as
  `Could not be read, interlaced (your hint)`.
- **User-Facing Behavior** says OK reports how many files it changed. After a
  group save the message counts every file that now has the hints, such as
  **4 files now have these playback hints.**, because the server's count
  includes files that already had them.

## Acceptance Criteria

- Hints persist, clear on defaults, and die with the item.
- The batch endpoint writes to a series' episodes and a collection's
  members and reports the count.
- `planPackaging` tests cover each hint overriding its fact, the crop
  changing the native canvas, and `play_safe` producing the fixed plan,
  each with its
  reason, a progressive hint under **Always fix**, and an interlaced hint under
  **Leave as is**.
- The real-FFmpeg suite crops a generated 16:9 fixture with baked-in bars
  to 4:3 and a capture frame has no bars.
- The dialog, details line, and filter row match the words above, and the
  wiki's Media Library page documents them.
