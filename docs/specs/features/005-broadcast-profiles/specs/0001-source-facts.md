# Source Facts

Status: Implemented

## Problem

A catalog scan probes every file with ffprobe, but only three facts cross
the probe boundary: duration, whether there is audio, and whether there is
video ([`parse-ffprobe-output.ts`](../../../../../packages/media/src/probe/parse-ffprobe-output.ts)).
kraziTV therefore cannot tell a 640x480 15 fps XviD rip from a 1080p HEVC
remux, so it packages both the same way: scaled to a 1920x1080 canvas and
re-encoded at full cost. Neither the owner nor kraziMorph
([spec 0002](0002-broadcast-profile.md)) can make a source-aware decision
without the source's facts, and the owner cannot see them in Media Library
either.

## Goals

- Record each media item's video and audio facts at probe time, as stored
  values with a version, so a plan never needs a second ffprobe.
- Show those facts in Media Library details in the owner's words, and let
  the **Filter…** dialog narrow the catalog by them, so an owner can find
  everything for a cartoon channel or every interlaced rip in one go.
- Add a **Decade** filter alongside, from each item's release year. It is
  unrelated to source facts and rides along because it changes the same
  dialog.
- Treat facts as unknown for items probed before this spec until their root
  is rescanned, and let every consumer handle unknown.
- Keep the probe one bounded ffprobe run per file, plus at most two bounded
  detection decodes only for files whose header does not say whether they
  are interlaced.

## Non-goals

- Deciding anything from the facts. kraziMorph does that in
  [spec 0002](0002-broadcast-profile.md).
- Owner-set facts. [Spec 0003](0003-source-hints.md) adds source hints.
- Detecting anything beyond interlacing by decoding frames.
- Bitrate, HDR metadata, chapters, or more than the first video and first audio stream.
- Using or showing subtitle tracks. This probe stores them so that
  [spec 0007](0007-subtitles.md), planned for 1.2, needs no second rescan.
- A migration that probes existing items in the background. A rescan
  re-probes every file already
  ([`catalog-scanner.ts`](../../../../../apps/server/src/catalog-scan/scanner/catalog-scanner.ts)).

## Dependencies And Spec Boundary

Extends the catalog probe from
[MVP spec 0002](../../001-mvp/specs/0002-media-catalog.md) and the Media
Library details from
[programming spec 0001](../../002-programming/specs/0001-metadata-enrichment.md).
Source facts are technical facts about the file, distinct from content
metadata: a correction never changes them, and a metadata refresh never
reads them.

## Vocabulary

| Term             | Meaning                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Source facts** | The technical facts ffprobe reports about one media item's first video and first audio stream, stored as probed. Null means not probed since this spec. |
| **Display size** | The frame size in square pixels after the sample aspect ratio is applied: a 720x480 file with a 32:27 sample aspect has an 854x480 display size.        |

## User-Facing Behavior

**Details…** in Media Library gains a **File** section under the existing
match and title facts:

```text
File
  Video     1920x1080, 23.98 fps, H.264 (8-bit), progressive
  Audio     AAC, 5.1, 48 kHz
  Length    42:17
```

- Interlacing reads **progressive** or **interlaced**. When the file's
  header does not say, the scan looked at the picture, and the detail reads
  **interlaced (detected)** or **progressive (detected)**. It is left out
  only when neither the header nor the picture gave an answer.
- A display size that differs from the stored frame size shows both:
  `720x480 (shown as 854x480)`.
- A sound layout the file does not name in a way owners know reads as a
  count, such as `AAC, 6 channels, 48 kHz`.
- A picture or sound track the probe found but could not describe shows
  **Could not be read** on its **Video** or **Audio** line. A file with no
  such track has no such line.
- An item probed before this spec shows **Rescan to read file details** in
  place of the section.
- Media Library's existing columns are unchanged.

### Filters

The **Filter media** dialog, which Media Library and the collection
picker share, gains these sections. Ticks OR within a section and AND
across sections, as the existing sections do.

| Section          | Ticks                                                                         | From                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **Picture size** | **4K**, **1080p**, **720p**, **SD**                                           | Frame height: 2160 and above; 1080 to 2159; 720 to 1079; 719 and below, so PAL and NTSC land together.   |
| **Shape**        | **Widescreen**, **4:3**                                                       | Display aspect, so an anamorphic DVD rip is widescreen: 1.6 (width over height) or wider, else 4:3.      |
| **Interlacing**  | **Interlaced**, **Progressive**                                               | The stored field order, from the header or the scan's detection alike.                                   |
| **Decade**       | One tick per decade present in the library, such as **1990s**, with its count | The first four digits of the item's release date: the owner's correction when there is one, else TMDB's. |

**Details** gains **Needs rescan**, for items with no source facts yet, so
an owner can see how much of the library is behind.

An item with unknown facts matches none of the Picture size, Shape, or
Interlacing ticks; an item with no release date matches no decade. The
wiki's Media Library page lists the new sections under **Finding things**.

## Technical Behavior

### Probe

`buildFfprobeArguments` requests, in addition to today's entries, for every
stream: `codec_name`, `profile`, `level`, `width`, `height`,
`sample_aspect_ratio`, `pix_fmt`, `field_order`, `avg_frame_rate`,
`channels`, `sample_rate`, `channel_layout`, the `language` tag, and the
`forced` and `default` dispositions. The parser picks the first
video stream that is not an attached picture and the first audio stream, as
it does for `hasVideo` and `hasAudio` today.

`MediaProbeResult` gains:

```ts
video: {
  codec: string;          // ffprobe's codec_name, e.g. "h264"
  profile: string | null; // "High", "Main 10"
  level: number | null;
  width: number;
  height: number;
  sampleAspectRatio: { num: number; den: number } | null;
  pixelFormat: string;    // "yuv420p", "yuv420p10le"
  fieldOrder: "progressive" | "interlaced" | null; // tt, bb, tb, bt map to interlaced
  fieldOrderSource: "header" | "detected" | null;
  frameRate: { num: number; den: number } | null;  // avg_frame_rate when positive
} | null;
audio: {
  codec: string;          // "aac", "ac3"
  channels: number;
  sampleRate: number;
  channelLayout: string | null;
} | null;
```

It also gains `subtitleTracks`, an array of
`{ index, codec, language, forced, default }` in stream order, empty when the
file has none. `index` counts subtitle streams from zero, as FFmpeg's `0:s:N`
does, and `language` is the tag as written, or null.

Each block is null when the file has no such stream. A frame rate ffprobe
reports as `0/0` is null. `field_order` values `tt`, `bb`, `tb`, and `bt`
become `interlaced`; `progressive` stays; anything else, including absent,
is null. The parser keeps today's duration rounding and today's errors;
malformed stream fields make that block null rather than failing the
probe, because a readable duration still makes the item playable.

### Interlace detection

A file whose header gives no `field_order` is common: 44% of the owner's
library. For those files only, after ffprobe succeeds and reports a video
stream, the scan runs a bounded FFmpeg decode of a 5-second sample
starting a tenth of the way into the file, past most intros, through the
`idet` filter and nothing else:

```text
ffmpeg -nostdin -v info -ss <10% of duration> -t 5 -i <file> -map 0:V:0 -vf idet -f null -
```

`0:V:0` is the first video stream that is not an attached picture, the one
the parser describes. Left to choose, FFmpeg decodes the largest picture,
which in a file with two may not be the one whose facts are stored.

Those 5 seconds settle only a progressive picture in which no frame looked
interlaced. Otherwise the scan decodes 30 seconds from the same point and
judges those instead, because a progressive file can show false interlaced
frames for seconds on end, and a still or dark picture shows too little.

`idet` reports, per sample, how many frames looked top-field-first,
bottom-field-first, progressive, or undetermined under its multi-frame
detection. The rule:

| Multi-frame counts                                   | Stored `field_order` | Source     |
| ---------------------------------------------------- | -------------------- | ---------- |
| interlaced (TFF + BFF) > progressive                 | `interlaced`         | `detected` |
| progressive > interlaced and undetermined under half | `progressive`        | `detected` |
| anything else, or the decode fails or times out      | null                 | null       |

The decode runs through the same concurrency limit and timeout as ffprobe
(`FFPROBE_CONCURRENCY`, `FFPROBE_TIMEOUT_MS`), needs the server's resolved
`FFMPEG_PATH`, which the prober gains as an option, and never changes the
item's status: a failed detection leaves a playable item with an unknown
field order. Both decodes share the one timeout. On the owner's library at the
default concurrency of four, a 5-second sample took about 1.7 seconds per
unlabeled file, against 7.7 for 30 seconds, which projects a first scan of
11,000 files to about an hour instead of 3.4 hours.

A rescan probes every file again, so detection must not repeat with it. The
probe records the file's size and modified time, read with `stat` just before
ffprobe runs. When a file's header is blank and its stored size, modified
time, and `source_facts_version` all match, the scan keeps the stored
detection result, including an undetermined one, and runs no decode. When the
decode fails or times out, the scan stores a null size and modified time, so
the next scan tries again. ffprobe itself still runs for every file, as today.

Telecined film, 24 fps pulled down to 29.97 fps, reads as interlaced to
this rule and is deinterlaced by spec 0002, which is the right outcome for
playback even though an inverse telecine would be purer.

### Persistence

One migration adds nullable columns to `media_items`:

| Column                     | Type                         |
| -------------------------- | ---------------------------- |
| `video_codec`              | text                         |
| `video_profile`            | text                         |
| `video_level`              | integer                      |
| `video_width`              | integer                      |
| `video_height`             | integer                      |
| `video_sar_num`            | integer                      |
| `video_sar_den`            | integer                      |
| `video_pixel_format`       | text                         |
| `video_field_order`        | text                         |
| `video_field_order_source` | text: `header` or `detected` |
| `video_frame_rate_num`     | integer                      |
| `video_frame_rate_den`     | integer                      |
| `audio_codec`              | text                         |
| `audio_channels`           | integer                      |
| `audio_sample_rate`        | integer                      |
| `audio_channel_layout`     | text                         |
| `subtitle_tracks`          | text: JSON array             |
| `probed_file_size`         | integer                      |
| `probed_file_modified_at`  | integer milliseconds         |
| `source_facts_version`     | integer                      |

`source_facts_version` is 1 when this spec's probe wrote the row and null
before, so a later spec that adds a fact can tell what needs a rescan
without a column per fact. The scan writer sets every column from the probe
result on each successful probe and keeps the stored values on a probe
failure, as it keeps `duration_ms` today. Columns rather than one JSON blob follow the
schema's style and keep a `Needs rescan` filter a plain null check. Subtitle
tracks are the exception: a reader wants the whole list and nothing filters
on it.

### Reads

- `PlayoutMedia` ([`playout/contracts.ts`](../../../../../packages/krazi-brain/src/playout/contracts.ts))
  gains `sourceFacts: SourceFacts | null`, read in the same snapshot as the
  entry. `ProgramPlayoutItem` and the signal port's selected program carry
  it through unchanged, so SignalPackager receives the facts with the item
  and never probes provider media, which spec 0006 of the MVP forbids.
- `GET /media-items/:id` returns `sourceFacts` in the same shape, or null.
- The catalog filter (`POST /media-items/matches`) gains `pictureSizes`,
  `shapes`, `fieldOrders`, `decades`, and the detail `needs_rescan`, each
  answered in SQL from the stored columns: height buckets on
  `video_height`, the aspect from `video_width * video_sar_num /
video_sar_den` against `video_height`, `video_field_order`, and
  `substr(release_date, 1, 4)` of the effective release date. Decades come
  back as `1990` for the 1990s.
- `GET /media-items/decades` lists the decades present with their item
  counts, the way the genre list serves the Genre section.

### Scan cost

The extra ffprobe entries make its JSON a few kilobytes per file, well
inside the 1 MiB output limit, and add no decoding. Interlace detection
adds a few seconds per unlabeled file, repeated only when the file changes. Scan
progress counts a detection as part of the file's probe, so the owner sees
one slower phase, not a new one.

## Data Model Impact

- `media_items`: the columns above. No new table.
- No change to schedule entries, blocks, collections, or channels.

## Architecture Boundaries

| Area              | Impact                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------- |
| Schedule          | None.                                                                                        |
| Playout timeline  | None; items gain a pass-through field.                                                       |
| Channel state     | None.                                                                                        |
| kraziBrain        | Carries `sourceFacts` on program playout items. Makes no decision from them.                 |
| SignalPackager    | Receives facts on `SignalPlayoutItem`; uses them only once spec 0002 exists.                 |
| Provider adapters | None.                                                                                        |
| `packages/media`  | Owns the probe and the `SourceFacts` type; `apps/server` owns the columns and the API shape. |

## Open Questions

None.

Decided on 2026-11-07: the filter dialog gains Picture size, Shape,
Interlacing, Needs rescan, and Decade. Codec and audio layout stay out
until a spec needs them.

Decided on 2026-12-23: the Shape filter's Widescreen starts at a display
aspect of 1.6, not 16:9, so encodes just short of 16:9 (848x480, 624x352,
slightly cropped files) and 1.66:1 films are not listed as 4:3. This is the
filter only; how a channel shapes a picture is
[spec 0002](0002-broadcast-profile.md)'s and stays at 16:9.

Decided on 2026-11-07: the scan detects interlacing with `idet` for files
whose header does not say, so Auto deinterlacing works without owner hints.

Decided on 2026-12-25: detection decodes 5 seconds first, and 30 unless those
are progressive with no interlaced frame. The 30-second sample made decoding
nearly all of a scan's time. On the owner's library:

- Trusting a 5-second interlaced answer was wrong for 7 of the 11 files it
  named, against 30 seconds.
- Of 60 files whose header says interlaced, 24 looked interlaced at 30
  seconds. This rule sent every one of those to the 30-second decode.
- Of 111 unlabeled progressive files, 3 needed the 30-second decode.

A file whose first 5 sampled seconds are cleanly progressive and whose later
picture is interlaced, such as after a title card, is still stored as
progressive. The owner's **Interlacing** hint corrects it.

Decided on 2026-12-23: the detection decode maps the video stream whose facts
are stored, so a file with two pictures never gets one's facts and the
other's field order.

Decided on 2026-12-23: a picture or sound track that exists (`hasVideo` or
`hasAudio`) but has a null block shows **Could not be read** on its line. The
line stays left out when there is no such track.

Decided on 2026-12-23: a file whose facts were never read keeps the wording
**Rescan to read file details**.

Decided on 2026-12-23: a sound layout with no familiar name keeps its count,
such as **6 channels**.

## Acceptance Criteria

- `parseFfprobeOutput` returns the video and audio blocks for a fixture
  with both streams, null blocks for audio-only and video-only fixtures,
  `interlaced` for each of the four interlaced `field_order` values, and
  null frame rate for `0/0`.
- The real-ffprobe integration suite asserts the facts of a generated
  anamorphic fixture, including its sample aspect ratio, and detection
  reads `interlaced (detected)` for a generated interlaced fixture with its
  header stripped and `progressive (detected)` for a progressive one. In a
  file with two pictures, detection judges the one whose facts are stored.
- A scan writes every column, a probe failure keeps the stored values, and an item from
  before the migration reads null facts with `source_facts_version` null.
- A second scan of an unchanged file with a blank header runs no detection
  decode; a changed size or modified time, or an earlier failed decode, runs
  one.
- The probe stores every subtitle track with its language and flags.
- Playout reads carry `sourceFacts` onto program items, and the signal port
  type-checks with the new field.
- Media Library details show the **File** section as worded above and the
  rescan notice for unprobed items, and **Could not be read** for a track
  that exists without facts.
- The filter dialog shows the four new sections and the **Needs rescan** tick
  with the words above; the catalog filter answers each from SQL, with unit tests for every bucket
  edge: 719 against 720, 1079 against 1080, 2159 against 2160, a 16:9
  anamorphic 720x480 as widescreen, aspects just below, at, and above 1.6,
  and a decade from a corrected year that differs from TMDB's.
- `GET /media-items/decades` lists only decades with at least one item.
- The wiki's Media Library page documents the **File** section and the new
  filter sections.
