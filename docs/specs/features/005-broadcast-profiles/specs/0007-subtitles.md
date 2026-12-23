# Subtitles

Status: Draft

Planned for 1.2, decided on 2026-12-23; not part of the 1.1 build. FFmpeg's
`subtitles` filter reads through the file before its first frame. On the
reference machine that took 8 seconds for a 1.8 GB episode, and a 5.5 GB film
produced no frame within a 50-second limit, while a prepared item has a
three-second lead. Text subtitles therefore need extracting before their show
airs, and this spec must be redesigned around that before it is accepted.
[Spec 0001](0001-source-facts.md) already stores the subtitle track list in
1.1, so no rescan will be needed.

## Problem

kraziTV drops every subtitle track. A channel of subtitled anime or
foreign films airs with no subtitles, and an English film with a scene of
foreign dialogue loses the forced subtitles that explain it. MPEG-TS has no
way to carry a text subtitle track that Plex, TVs, and the browser player
all understand: broadcast carries captions embedded in the video or bitmap
subtitles, FFmpeg cannot produce embedded captions from a text track, and
the browser TV program shows none of them. The one thing that works
everywhere is drawing the subtitles into the picture.

## Goals

- Let a channel burn subtitles into the picture when the file has them.
- Burn only forced subtitles on a channel that wants dialogue in its own
  language, so a foreign scene in an English film still reads.
- Choose the right track by language without the owner editing files.
- Keep the splice, join, and stand-in code unchanged: a burned-in subtitle
  is just picture.

## Non-goals

- Subtitles a viewer can turn on and off, in Plex or in the browser. That
  needs caption injection with tooling FFmpeg lacks, and the browser
  player would still show nothing; a later spec may spike it.
- External subtitle files beside the media. Only tracks inside the file.
- Styling choices. Text subtitles render with their own styling when they
  have it, as ASS does, else FFmpeg's default.
- Subtitles on filler, stand-ins, or black tails, which have none.

## Dependencies And Spec Boundary

Extends [spec 0001](0001-source-facts.md)'s probe with the subtitle track
list and [spec 0002](0002-broadcast-profile.md)'s profile and plan. The
burn-in is one more video filter in the packaging plan.

## User-Facing Behavior

The Broadcast tab gains two controls after **Sound**:

| Control               | Choices, default first                                                       |
| --------------------- | ---------------------------------------------------------------------------- |
| **Subtitles**         | **Off**; **Forced only**, for foreign scenes; **On when the file has them**. |
| **Subtitle language** | A language list, default **English**. Shown once Subtitles is not Off.       |

Help text under Subtitles: "Subtitles are drawn into the picture, so they
show everywhere kraziTV plays and cannot be switched off while watching."

Media Library details gain a **Subtitles** line in the **File** section
listing the tracks: `English (forced), English, Japanese`.

## Technical Behavior

### Probe

Spec 0001's probe also reads every subtitle stream's `codec_name`, its
`language` tag, and its `forced` and `default` dispositions, stored on
`media_items` as `subtitle_tracks`, a JSON array of
`{ index, codec, language, forced, default }` in stream order. One JSON
column rather than a table, because the plan reads the whole list at once
and nothing filters on it.

### Track choice

kraziMorph picks at most one track, in this order, and records it in the
reasons list as `{ rule: "subtitles"; track: number; because: ... }`:

| Policy           | Pick                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `off`            | None.                                                                                                          |
| `forced_only`    | The first forced track in the profile's language; else the first forced track; else none.                      |
| `when_available` | The first non-forced track in the profile's language; else the first forced track in that language; else none. |

A file whose tracks are unknown, because it was probed before this spec,
gets none and the reason `unknown_tracks`.

### Burn-in

Text tracks (`subrip`, `ass`, `ssa`, `mov_text`, `webvtt`) render through
the `subtitles` filter, which needs an FFmpeg built with libass; bitmap
tracks (`hdmv_pgs_subtitle`, `dvd_subtitle`) overlay through
`-filter_complex` with the track mapped as a second input. The filter sits
after deinterlacing and before the scale, so subtitles scale with the
picture and sit inside the native canvas. A packager whose FFmpeg lacks
libass, detected once at startup from `ffmpeg -filters`, plans no burn-in
for text tracks and logs why.

### Seek alignment

A program joined in progress starts with `-ss` before the input, which
resets the output timeline to zero, while the `subtitles` filter reads the
file by its own clock. The spike below settles whether `-copyts` with
`-start_at_zero`, or passing the seek offset into the filter, keeps
subtitles in time after a join; the spec promises only that they are.

### Cost

libass rendering adds little once the subtitles are loaded, but loading them
reads through the file, as the note at the top explains; a bitmap overlay
decodes a second stream.
Both are far below the encoder's cost. A burned-in track cannot change at
a splice because it is pixels, so nothing in the session changes.

## Data Model Impact

- `media_items.subtitle_tracks`, JSON, null until probed.
- `channel_broadcast_profiles.subtitles` and `subtitle_language`.

## Architecture Boundaries

| Area              | Impact                                                          |
| ----------------- | --------------------------------------------------------------- |
| Schedule          | None.                                                           |
| Playout timeline  | None.                                                           |
| Channel state     | None.                                                           |
| kraziBrain        | None; the facts and profile pass through.                       |
| SignalPackager    | Track choice in kraziMorph, one filter in the argument builder. |
| Provider adapters | None.                                                           |
| `packages/media`  | Reads subtitle streams in the probe.                            |
| Web app           | Two controls on the Broadcast tab, one line in Media details.   |

## Spike Before Acceptance

1. Seek alignment: a program joined ten minutes in shows the right
   subtitle at the right time, for a text track and a bitmap track.
2. The Docker image's FFmpeg has libass and a font that covers Latin,
   Cyrillic, and CJK scripts, or the image gains them.
3. A splice from a subtitled item to an unsubtitled one changes nothing in
   the signal, confirmed by the existing clean-decode check.

## Open Questions

1. Should **Subtitle language** default from a server-wide preference
   instead of English, once one exists?
2. Should a channel offer burn-in for a specific second language, for
   example Japanese audio with English subtitles only when the audio is
   not English? That is a rule on the audio language and may belong with
   source hints.

## Acceptance Criteria

- The probe stores every subtitle track with its language and flags, and
  Media details list them.
- kraziMorph's track choice is covered by a table over the three policies,
  forced and non-forced tracks, matching and non-matching languages, and
  unknown tracks.
- The argument builder test asserts the filter chain order for a text
  track and the second input for a bitmap track.
- The real-FFmpeg suite burns a generated SRT into a program joined in
  progress and a capture frame shows the expected cue.
- The Broadcast tab shows the two controls and the wiki's My Channels
  page documents them.
