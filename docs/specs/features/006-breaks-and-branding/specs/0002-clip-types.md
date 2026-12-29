# Clip Types

Status: Implemented

## Problem

kraziTV treats every file as something to schedule: an episode, a movie, or
an extra. A 30-second ad is looked up on TMDB, counted as an outstanding
file, and offered to a channel as a show. Buckets
([spec 0003](0003-channel-buckets.md)) need to know which files are
commercials, filler, and so on, and nothing in a file says so.

## Goals

- Let the owner say what a folder holds once, and have every file in it follow.
- Let the owner browse Media Library by folder and act on a whole folder.
- Handle a folder that mixes shows and clips without sorting it by hand.
- Keep clips out of TMDB lookups, show suggestions, and the tray reminders about
  lookups, collections, and breaks.

## Non-goals

- Recognizing an ad from its picture or sound.
- Splitting compilations. One file is one clip.
- Moving or renaming the owner's files.
- Showing folders or files that are not in the catalog.

## Vocabulary

| Term          | Meaning                                                                                                                             |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Clip type** | What a media item is for: show (the default), commercial, filler, promo, bumper, station ID, or infomercial.                        |
| **Clip**      | A media item whose clip type is anything but show or infomercial. An infomercial is a program: it takes a slot and a guide listing. |

"Show" here covers episodes and movies. It is a clip type, not a content type:
TMDB's `content_type` still tells an episode from a movie.

### Renaming today's filler

"Filler" began as the word for the **Programming resumes at** screen
([ADR 0024](../../../../adrs/0024-planned-off-air-coverage.md)), which owners
already see called **Off air**. The first ticket renames it to **off air** in
code, in `GLOSSARY.md`, and in the ADR's successor, with no change in
behavior. The API's `type: "filler"` changes with it: the web app is the only
client in this repository that reads it, and it ships with the server. Only then does "filler" take the meaning above.

## User-Facing Behavior

### Browsing by folder

Media Library lists every file in one flat list today. **View** above that list
switches between **All files**, the list as it is now and the default, and
**Folders**.

- **Folders** starts at the media roots. Opening one shows its folders, then
  its files, one level at a time. The path along the top leads back to any
  level.
- A folder row shows its name, how many files it holds at every level below it,
  its type when that isn't show, and a **…** menu.
- File rows, **Details…**, and selecting files work as they do in **All files**.
- Searching or filtering while a folder is open lists the matching files at
  every level below it. Clearing the search returns to the folder.
- A folder appears only while it holds a cataloged file.

| In a folder's **…** menu   | What it does                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------- |
| **What's in this folder…** | Sets the folder's clip type, as below                                              |
| **Find breaks**            | Checks its files for breaks, at every level ([spec 0001](0001-break-detection.md)) |

A media root's existing **…** menu gains both. A show has no menu of its own:
its series folder's menu is the show's menu.

### Setting a type

- In Media Library, **What's in this folder…** on a media root or any folder
  below it sets a clip type. The closest folder wins: `TV Shows/` can be shows
  while `TV Shows/Weeds/Specials/` is filler.
- **Type…** on selected files sets it on those files. A file's own type wins
  over its folder's, until the owner picks **Same as folder**.
- New files take their folder's type when they are scanned.

### Suggestions for mixed folders

kraziTV suggests types and never applies one by itself. **Review suggestions
(12)…** sits next to **Review matches** above Media Library's file list, with
how many are waiting, and is disabled at zero. It lists them, sorted by length,
with why each was suggested and a tick for each. The owner can tick a whole group.

| Evidence                                                                                                                                                                                          | Suggests                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| A folder named for a type, such as `Commercials`, `Ads`, `Bumpers`, `Station ID`                                                                                                                  | That type               |
| An extra, which kraziTV already recognizes by its folder                                                                                                                                          | Filler                  |
| 3 minutes or less, no episode number, and no accepted TMDB match. A name that could hold an episode number, such as `E01`, `01 - Pilot`, `Ep 1`, or `Part 1`, gets no suggestion from its length. | Commercial              |
| Season 0, or no episode number inside a series folder                                                                                                                                             | Filler, listed unticked |

Season 0 starts unticked because some specials, such as a Christmas episode,
are real episodes the owner wants in the rotation. Extras are only
suggested, never made filler outright, because trailers and deleted scenes often
make poor filler. Declining a suggestion is
remembered for that file, and accepting others in its folder never retypes it.

Only files that count as shows are asked about, so a folder the owner has typed as
filler is never second-guessed. Ticking a group covers all of it, however long the
list.

### Elsewhere

- The filter dialog gains a **Type** section, for Media Library and the
  collection picker. Its existing **Type** section (Movie, TV episode, Extra,
  Unidentified) is renamed **Content**.
- Media Library shows the type of anything that isn't a show.
- Collections can hold any mix of types.

## Technical Behavior

- The effective type is the file's own, else the closest folder's, else
  `show`. One function in `packages/media` resolves it from a path, so the
  server and suggestions never disagree.
- Clips and infomercials are never looked up on TMDB, never outstanding, and
  never in a collection recommendation, so the tray reminders about lookups,
  collections, and breaks leave them out. **New files found** counts every file
  waiting for a scan, clips included, because a clip needs its scan too.
- Clips and infomercials are never checked for breaks, by a folder's **Find breaks** or any other
  way, since nothing airs inside them.
- Changing a type to or from `show` does not remove the item from collections
  or assignments that already hold it. The owner put it there.
- Programming passes over a clip it reaches only through an automatic collection,
  which picked it up by itself; one in a manual collection, or assigned as a
  single item, airs as a program.
- The duration floor that makes an item schedulable does not apply to clips
  in buckets. They need only be playable and at least 3 seconds long, because
  what follows a shorter one could not be ready in time
  ([spec 0004](0004-breaks-and-the-clock.md)).
- Folders are worked out from the paths of cataloged files, never by reading the
  disk, so an offline drive can still be browsed. The server returns one level
  at a time, in pages, with its counts.

## Data Model Impact

The folder view stores nothing.

- `media_folder_types`: media root, normalized folder path, clip type.
- `media_items.clip_type`: nullable; null means same as folder.
- `media_items.effective_clip_type`: the resolved type, kept for filtering and
  counting. Only the one resolver writes it, whenever a folder's type, a file's
  own type, or a scan changes it.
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

None.

## Acceptance Criteria

- The owner can go from a media root down to any cataloged file and back up,
  and a folder's count matches the files below it.
- Searching in an open folder finds only files at or below it.
- **What's in this folder…** and **Find breaks** apply to files at every level below
  the folder and to none outside it.
- **All files** stays the default and works as before.
- A type set on a folder applies to every file below it, a closer folder
  overrides it, and a file's own type overrides both.
- A newly scanned file in a commercials folder is never looked up on TMDB and
  never raises the outstanding count.
- No suggestion changes a type until the owner accepts it, and a declined
  one does not come back after a rescan.
- Season 0 suggestions start unticked.
- A file in a folder the owner typed as a clip is never suggested.
- A folder typed while a scan runs gives its type to the files that scan adds.
- The count on **Review suggestions** matches the list it opens, and declined
  suggestions are not counted.
- **Find breaks** on a folder holding shows and commercials checks only the shows.
- The off air rename changes no transmitted output, guide listing, or XMLTV.
- The wiki explains the folder view, folder types, and the review list.
