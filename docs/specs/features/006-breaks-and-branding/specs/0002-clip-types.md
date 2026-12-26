# Clip Types

Status: Draft

## Problem

kraziTV treats every file as something to schedule: an episode, a movie, or
an extra. A 30-second ad is looked up on TMDB, counted as an outstanding
file, and offered to a channel as a show. Buckets
([spec 0003](0003-channel-buckets.md)) need to know which files are
commercials, filler, and so on, and nothing in a file says so.

## Goals

- Let the owner say what a folder holds once, and have every file in it follow.
- Handle a folder that mixes shows and clips without sorting it by hand.
- Keep clips out of TMDB lookups, show suggestions, and tray counts.

## Non-goals

- Recognizing an ad from its picture or sound.
- Splitting compilations. One file is one clip.
- Moving or renaming the owner's files.

## Vocabulary

| Term          | Meaning                                                                                                                             |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Clip type** | What a media item is for: show (the default), commercial, filler, promo, bumper, station ID, or infomercial.                        |
| **Clip**      | A media item whose clip type is anything but show or infomercial. An infomercial is a program: it takes a slot and a guide listing. |

"Show" here covers episodes and movies. It is a clip type, not a content type:
TMDB's `content_type` still tells an episode from a movie.

### Renaming today's filler

"Filler" today means the **Programming resumes at** screen
([ADR 0014](../../../../adrs/0014-planned-filler-coverage.md)), which owners
already see called **Off air**. The first ticket renames it to **off air** in
code, in `GLOSSARY.md`, and in the ADR's successor, with no change in
behavior. Only then does "filler" take the meaning above.

## User-Facing Behavior

### Setting a type

- In Media Library, **What's in this folder…** on a media root or any folder
  below it sets a clip type. The closest folder wins: `TV Shows/` can be shows
  while `TV Shows/Weeds/Specials/` is filler.
- **Type…** on selected files sets it on those files. A file's own type wins
  over its folder's, until the owner picks **Same as folder**.
- New files take their folder's type when they are scanned.

### Suggestions for mixed folders

kraziTV suggests types and never applies one by itself. **Review
suggestions…** lists them, sorted by length, with why each was suggested and a
tick for each. The owner can tick a whole group.

| Evidence                                                                         | Suggests                |
| -------------------------------------------------------------------------------- | ----------------------- |
| A folder named for a type, such as `Commercials`, `Ads`, `Bumpers`, `Station ID` | That type               |
| An extra, which kraziTV already recognizes by its folder                         | Filler                  |
| 3 minutes or less, no episode number, and no accepted TMDB match                 | Commercial              |
| Season 0, or no episode number inside a series folder                            | Filler, listed unticked |

Season 0 starts unticked because some specials, such as a Christmas episode,
are real episodes the owner wants in the rotation. Declining a suggestion is
remembered for that file.

### Elsewhere

- The filter dialog gains a **Type** section, for Media Library and the
  collection picker.
- Media Library shows the type of anything that isn't a show.
- Collections can hold any mix of types.

## Technical Behavior

- The effective type is the file's own, else the closest folder's, else
  `show`. One function in `packages/media` resolves it from a path, so the
  server and suggestions never disagree.
- Clips and infomercials are never looked up on TMDB, never outstanding, and
  never counted by a tray reminder or a collection recommendation.
- Changing a type to or from `show` does not remove the item from collections
  or assignments that already hold it. The owner put it there.
- The duration floor that makes an item schedulable does not apply to clips
  in buckets. They need only be playable.

## Data Model Impact

- `media_folder_types`: media root, normalized folder path, clip type.
- `media_items.clip_type`: nullable; null means same as folder.
- `clip_type_suggestion_decisions`: declined suggestions, by media item.

## Architecture Boundaries

| Area              | Impact                            |
| ----------------- | --------------------------------- |
| Schedule          | None directly.                    |
| Playout timeline  | None.                             |
| Channel state     | Renames filler to off air.        |
| kraziBrain        | Renames filler to off air.        |
| SignalPackager    | Renames filler to off air.        |
| Provider adapters | None. XMLTV already says Off air. |

## Open Questions

- Should an extras folder default to filler outright, with no review? The
  owner's extras are nearly all filler, but trailers and deleted scenes differ.
- Does any API client read `type: "filler"` today? If so the rename is breaking.

## Acceptance Criteria

- A type set on a folder applies to every file below it, a closer folder
  overrides it, and a file's own type overrides both.
- A newly scanned file in a commercials folder is never looked up on TMDB and
  never raises the outstanding count.
- No suggestion changes a type until the owner accepts it, and a declined
  one does not come back after a rescan.
- Season 0 suggestions start unticked.
- The off air rename changes no transmitted output, guide listing, or XMLTV.
- The wiki explains folder types and the review list.
