# Station Branding

Status: Draft

## Problem

A real channel is recognizable with the sound off: a logo in the corner, "We'll
be right back", a station ID on the hour. Few owners have clips like that,
and making them takes video editing.

## Goals

- One logo per channel, used everywhere the channel's branding appears.
- Bumpers and station IDs without editing any video.

## Non-goals

- A video or graphics editor.
- Animated logos.
- Branding inside Plex's own channel list.

## Vocabulary

| Term               | Meaning                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------- |
| **Station logo**   | The one picture an owner uploads for a channel.                                               |
| **Station bug**    | The station logo drawn small in a corner of the picture while shows air.                      |
| **Generated clip** | A bumper, station ID, or promo kraziTV renders from a background, the station logo, and text. |

## User-Facing Behavior

Channel Properties gains a **Branding** tab:

- **Logo…** uploads an SVG or PNG and shows it on light and dark.
- **Show it in the corner** is off at first. It offers four corners, three
  sizes, and how solid it is, with a preview over a frame of one of the
  channel's shows.
- The bug shows over shows and infomercials, and hides over commercials,
  filler, bumpers, station IDs, promos, and off air.

**Make them for me**, in the Bumpers and Station IDs buckets, opens a small
dialog:

- A background: one of the built-in calm videos, such as ocean waves or
  clouds, a video from the library, or a plain color.
- Words, filled in at first: "We'll be right back", "And now back to {show}",
  "You're watching {channel name}", "Channel {number}".
- A preview that plays, and a length: 5 seconds for a bumper, 10 for a station ID.

It works without a logo, using the channel's name instead.

## Technical Behavior

- An uploaded SVG is turned into a PNG once, on upload, by a renderer that
  loads nothing external and runs no script. Only the PNG is used after that,
  and the SVG is never served to a browser. Uploads over 2 MB are refused.
- The bug is a field of the broadcast profile that kraziMorph adds to the
  packaging plan, sized from the canvas height so it looks the same at any
  resolution. Every item is already re-encoded, so it needs no new mode.
- For hardware encoding, the plan must draw the bug before frames reach the
  graphics chip, or on it. The spec's spike measures the cost.
- A generated clip is described by its background, words, and logo. It is
  rendered once to a file in kraziTV's data folder and reused until one of
  those changes. `{show}` makes one clip per show.
- A generated clip that is not ready is skipped, never waited for.
- Built-in videos ship with a license that allows redistribution under the
  AGPL and are listed in `THIRD_PARTY_NOTICES.md`.

## Data Model Impact

- `channel_branding`: logo file, corner, size, opacity, bug on or off.
- `generated_clips`: channel, kind, background, words, rendered file, and the
  inputs' fingerprint.

## Architecture Boundaries

| Area              | Impact                                                     |
| ----------------- | ---------------------------------------------------------- |
| Schedule          | None.                                                      |
| Playout timeline  | Generated clips air as clips do.                           |
| Channel state     | None.                                                      |
| kraziBrain        | Chooses a generated clip as it would any other.            |
| SignalPackager    | Draws the bug; renders generated clips.                    |
| Provider adapters | May offer the logo as the channel's icon in XMLTV and M3U. |

## Open Questions

- Which built-in videos, and how much do they add to the Docker image? A
  handful of short loops at 1080p is the target.
- Hiding the bug during commercials is proposed, not confirmed by the owner.
- Should a change to the logo or bug restart a running channel, or wait for
  the next item?

## Acceptance Criteria

- A new owner can have a station ID on air without leaving kraziTV or
  supplying a file.
- The bug appears over a show and not over a commercial, at the same relative
  size at 480p and 1080p, in software and hardware encoding.
- An SVG with a script or an external reference renders without either.
- Changing the logo makes new generated clips and leaves the airing item alone.
- Every built-in video's license is recorded.
