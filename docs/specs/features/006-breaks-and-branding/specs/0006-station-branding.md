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
- Branding in Plex beyond the channel's icon.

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
- Music: one of two or three short, calm built-in beds, **No music**, or **Use my
  own…**, which uploads an audio file.
- Words, filled in at first: "We'll be right back", "And now back to {show}",
  "You're watching {channel name}", "Channel {number}".
- A preview that plays, and a length from 3 to 15 seconds, at first 5 for a bumper
  and 10 for a station ID.

It works without a logo, using the channel's name instead.

## Technical Behavior

- An uploaded SVG is turned into a PNG once, on upload, by a renderer that
  loads nothing external and runs no script. Only the PNG is used after that,
  and the SVG is never served to a browser. Uploads over 2 MB are refused.
- Uploaded music is checked with ffprobe and kept in kraziTV's data folder. Uploads
  over 20 MB are refused.
- The bug travels with each program, as source hints do, and not in the broadcast
  profile, which a running channel keeps until it restarts. kraziMorph adds it to
  the packaging plan, sized from the canvas height so it looks the same at any
  resolution. Every item is already re-encoded, so it needs no new mode.
- For hardware encoding, the bug is drawn before frames reach the graphics chip.
  FFmpeg scales the logo once per program, so this does not slow encoding
  measurably.
- A generated clip is described by its background, music, words, and logo. It is
  rendered once to a file in kraziTV's data folder and reused until one of
  those changes. `{show}` makes one clip per TV series the channel can
  air, chosen only for that series' breaks. For a movie, or an episode matched to no
  series, it reads "the movie" or "our show", and one clip serves them all.
- A generated clip that is not ready is skipped, never waited for.
- The built-in videos are about five short, silent 1080p loops: ocean waves,
  clouds, rain on a window, city lights, and old TV static. With the music they
  add at most 50 MB to the Docker image.
- A changed logo or bug shows from the next playout item, and never restarts a
  running channel. The old logo's file stays until the next server start, since
  what is on the air may still be reading it.
- XMLTV names a channel's logo as its icon. Plex fetches it with no session, so
  one public route serves the PNG and nothing else.
- Built-in videos and music ship with a license that allows redistribution under the
  AGPL and are listed in `THIRD_PARTY_NOTICES.md`.

## Data Model Impact

- `channel_branding`: logo file, corner, size, opacity, bug on or off.
- `generated_clip_settings`: what the owner chose, one row per channel and bucket:
  background, music, words, and length.
- `generated_clips`: one row per rendered file: channel, bucket, bumper direction,
  series, words as drawn, file, and the inputs' fingerprint.

## Architecture Boundaries

| Area              | Impact                                                                   |
| ----------------- | ------------------------------------------------------------------------ |
| Schedule          | None.                                                                    |
| Playout timeline  | Generated clips air as clips do.                                         |
| Channel state     | None.                                                                    |
| kraziBrain        | Chooses a generated clip as it would any other, for its own series only. |
| SignalPackager    | Draws the bug; renders generated clips.                                  |
| Provider adapters | Offer the logo as the channel's icon in XMLTV.                           |

## Open Questions

None. BRAND-001 measured what the bug costs to draw, in the
[plan](../../../../implementation_plan/006-breaks-and-branding/0006-station-branding.md).

## Acceptance Criteria

- A new owner can have a station ID on air without leaving kraziTV or
  supplying a file.
- The bug appears over a show and not over a commercial, at the same relative
  size at 480p and 1080p, in software and hardware encoding.
- An SVG with a script or an external reference renders without either.
- Changing or removing the logo makes new generated clips and leaves the airing
  item alone, bug included.
- "And now back to" always names the show that is returning, and never airs once
  the show is over.
- Every built-in video's and music bed's license is recorded, and together they
  are at most 50 MB.
- A generated clip has sound unless the owner picks **No music**.
- A channel with a logo shows it in Plex's channel list after a guide refresh.
