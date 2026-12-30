# Channel Buckets

Status: In Development

## Problem

A channel's identity is as much in its ads and bumpers as in its shows. A
kids' channel may want promos and no commercials; a late-night channel wants
late-night ads. The owner needs one place to say what a channel airs around
its shows.

## Goals

- One screen with every kind of clip a channel can air.
- An empty channel behaves exactly as it does today.
- Reuse collections, so one pool of ads can serve many channels.

## Non-goals

- Deciding when a clip airs. [Spec 0004](0004-breaks-and-the-clock.md) does.
- Ad campaigns, quotas, or paid placement.
- Filling buckets from a channel template. A template cannot know which clips the
  owner has.
- Buckets per show or per rule. A bucket belongs to the channel.

## Vocabulary

| Term       | Meaning                                                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Bucket** | What one channel may air of one kind: commercials, filler, promos, bumpers, station IDs, or infomercials. Empty means off. |

## User-Facing Behavior

Channel Properties gains a **Breaks** tab listing the six buckets in the order
above. Each shows what is in it, or **Nothing yet**, and an **Add…** button.

- **Add…** opens the picker filtered to that bucket's type. The owner can
  clear the filter and add any collection or single item, a TV show included.
- To add a folder, the picker offers **Make a collection from this folder**,
  so a bucket only ever holds collections and items. It makes an automatic
  collection of every file at any level below the folder, so new files join it
  after a scan. **Also mark this folder as commercials**, worded for the bucket,
  sets the folder's [type](0002-clip-types.md#setting-a-type) too. It is offered
  while the folder counts as shows, and starts ticked unless a file in it is
  matched on TMDB.
- **Make them for me** is one more thing that can be added to Bumpers and
  Station IDs ([spec 0006](0006-station-branding.md)) and Promos
  ([spec 0007](0007-generated-promos.md)).
- Anything in a bucket can have optional hours, such as 10 PM–4 AM. Without
  them it can air any time.
- There is no on/off switch. Removing the last thing turns the bucket off.
- A bumper is marked **Going to a break**, **Coming back**, or **Either**, on
  the clip itself.
- The Infomercials bucket also shows its window
  ([spec 0005](0005-infomercial-window.md)).
- The break settings from [spec 0004](0004-breaks-and-the-clock.md) sit on the
  same tab, and appear once Commercials or Filler holds something.

When a bucket can't do its job, the tab says so in place: "Everything here
airs only from 10 PM to 4 AM, so there are no commercials during the day."

### How few ads is too few

The tab estimates repetition from the channel's settings: "About 60 different
ads. Each would air about 4 times a day." It is information, not a limit. A
channel on **Every show** needs roughly 770 thirty-second spots a day, so 100
ads would each air about 8 times.

## Technical Behavior

- Hours are local times in the programming timezone and may cross midnight.
- A clip in two members of one bucket counts once, and may air in either one's
  hours. If either has no hours, it may air any time.
- A missing or unplayable clip is skipped, and stays in its collection.
- Any bucket change regenerates the channel's future schedule from the
  regeneration boundary, like any other programming change.
- Removing a collection or item from the catalog removes it from buckets.
- A folder collection remembers the folder's path. Removing its media root empties
  it, and adding the root again fills it after a scan.

## Data Model Impact

- A new kind of collection criterion, `folder`, holding the folder's full path,
  beside series, franchise, tag, and genre. If
  [combined criteria](../../002-programming/specs/0015-combined-collection-criteria.md)
  are built first, it is one more condition there. It matches extras too, as a
  tag condition does, so a `Featurettes` folder is not left empty.
- `channel_bucket_members`: channel, bucket, position, source (collection,
  media item, or generated), optional start and end minute of the day. A check
  enforces the source either/or, as assignment members do.
- `media_items.bumper_direction`: nullable `out` or `in`; null is either.

## Architecture Boundaries

| Area              | Impact                                                       |
| ----------------- | ------------------------------------------------------------ |
| Schedule          | A bucket change regenerates future entries.                  |
| Playout timeline  | None until spec 0004.                                        |
| Channel state     | None.                                                        |
| kraziBrain        | Receives resolved bucket contents as an input to generation. |
| SignalPackager    | None.                                                        |
| Provider adapters | None.                                                        |

## Open Questions

None.

## Acceptance Criteria

- A channel with six empty buckets generates the same schedule as before.
- A file added to a folder whose collection is in a bucket can air from that
  bucket after the next scan, with no other action.
- Removing a media root and adding it again fills its folder collections after a
  scan.
- Adding an untyped folder of ads with the box ticked makes them commercials, and
  none is looked up on TMDB again.
- One collection can be in buckets on several channels.
- Each picker opens filtered to its type, and accepts another type once the
  filter is cleared.
- A clip with hours 10 PM–4 AM airs at 11 PM and 3 AM and never at noon,
  on both days of a daylight-saving change.
- Removing the last member of a bucket stops that kind from airing in every
  entry generated afterward, and never changes the airing item.
- The wiki describes the **Breaks** tab.
