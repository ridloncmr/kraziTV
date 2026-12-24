# 0018 A Tuned Viewer Joins About Ten Seconds Behind The Live Edge

## Status

Accepted on 2026-10-23. Replaces two MVP defaults
[spec 0006](../specs/features/001-mvp/specs/0006-signal-packager.md) selected
from the compatibility spike: late joins replaying from the newest PAT, and
input pacing with no startup burst. Keeps
[ADR 0008](0008-shared-active-channel-stream-workers.md)'s one shared signal
per channel and [ADR 0016](0016-prepared-ffmpeg-process.md)'s prepared
processes unchanged.

Amended on 2026-12-23: `zerolatency` now runs with its sliced threads turned
off, so a process that uses it keeps real time on a busy machine. See
[the amendment](#amendment-2026-12-23-zero-latency-without-sliced-threads).
A second amendment that day moves a viewer's start by one keyframe where a
program ends before its sound follows. See
[that amendment](#amendment-2026-12-23-a-start-its-sound-follows).

[ADR 0023](0023-software-retry-for-hardware-items.md) shortens the ten-second
limit on holding a first tune when the graphics chip encodes the item.

## Context

Every Plex tune froze on its first frame for about ten seconds, then played
without trouble ([issue #30](https://github.com/ridloncmr/kraziTV/issues/30)).
Plex's log for one tune: playing 5 s after the tune, then `buffering` for
10.6 s, then `playing` for good. Capturing the stream route showed why: a new
viewer, first or late, never held more than about 0.2 s of media ahead of
wall-clock time. Plex's player fills a buffer of roughly ten seconds before
it plays smoothly, and with nothing banked it could only fill at 1x speed.
Late joins also began mid-GOP, so up to a second of replay could not be
decoded.

## Decision

- **A joining viewer's replay starts about ten seconds back, on a
  keyframe.** The join point is the PAT before the tenth-newest video
  keyframe in the retained signal, or before the oldest one when less is
  retained. Each GOP is one second, so counting keyframes measures the
  backlog without reading timestamps, which restart with every FFmpeg
  process. Code name `JOIN_BACKLOG_MS`.
- **A session's first FFmpeg process bursts the backlog.** A program
  without a black tail starts up to the backlog earlier in its media, never
  before its start, and reads that span with `-readrate_initial_burst`
  before `-re` pacing applies. Its output runs that much longer, so the live
  edge stays on schedule and the item still ends at its boundary. Filler and
  black tails are paced by real-time filters, which would undo a burst, so
  a session starting on one starts without a backlog.
- **The first viewer's tune answers only once the backlog exists.** Plex
  starts playing on the first frames it receives and then stalls again to
  fill its buffer, so a backlog delivered while it builds played, stopped,
  then played. The session's first process is ready only after it has
  written one keyframe per second of its burst plus the one it starts on,
  or after 10 s with a keyframe written, so a slow encoder never holds a
  tune without bound. Plex waited out 6, 10, and 15 s tunes through its
  own tune API. The worker's startup timeout is therefore 12 s; its
  transition recovery window and write-authority wait keep 2 s, as
  separate settings.
- **A bursting first process encodes with x264's `veryfast` preset.** The
  tune waits on the burst, and `-tune zerolatency`'s sliced threading
  halved x264's speed; a burst reads its input at once, so the lookahead
  `zerolatency` removes costs nothing there. A first process with nothing
  to burst keeps `zerolatency`.
- **Retention holds the backlog, and each viewer's queue holds more.** The
  server retains 16 MiB, ten seconds up to about 12 Mbps, and allows each
  subscriber 32 MiB, so a queue that starts with a full replay is never cut
  off for it.

## Consequences

- Every viewer watches about ten seconds behind the schedule and guide.
  The schedule, transitions, and the live edge itself are unchanged.
- A late joiner receives the backlog at once. A cold start's tune takes
  about as long as FFmpeg needs to encode the backlog: on the reference
  machine, with another channel and Plex transcoding alongside, cold tunes
  answered after 2.7 to 2.9 s with 10.5 to 11.3 s of media. Because the
  schedule moves on during that wait, the first viewer of a cold channel
  watches that much further behind it than ten seconds.
- Spec 0006's initial tune drift is now measured at the live edge; the
  first output a viewer receives is up to the backlog older. Spec 0006's
  2,000 ms startup timeout no longer applies to the first process.
- Seeking within Plex restarts Plex's own transcoder, so it can still
  buffer; the backlog only covers the tune.
- Retained memory per active channel rises from 4 MiB to at most 16 MiB.

## Amendment 2026-12-23: Zero Latency Without Sliced Threads

**Every process that uses `-tune zerolatency` also passes
`-x264-params sliced-threads=0`.** Those are a session's first process with
nothing to burst, black tails, filler, and stand-ins. The tune turns on
sliced threads, which split each frame across every core and wait for the
slowest one, so when other work holds the cores the encoder falls behind the
clock. The rest of the tune, no lookahead and no B-frames, stays.

Measured on the reference machine (12 threads, FFmpeg 6.1.1) with 5 s items
at 1080p, three runs each, idle and beside 12 busy loops:

| Process              | Sliced threads | First output, idle | First output, busy | Ends, idle | Ends, busy |
| -------------------- | -------------- | ------------------ | ------------------ | ---------- | ---------- |
| First, with no burst | On             | 0.16-0.37 s        | 0.35-0.40 s        | 5.0-5.1 s  | 9.2-9.7 s  |
| First, with no burst | Off            | 0.53-0.54 s        | 0.70-0.72 s        | 5.0 s      | 5.1-5.2 s  |
| Black tail           | On             | 0.52-0.53 s        | 0.61-0.67 s        | 5.2 s      | 6.7-8.1 s  |
| Black tail           | Off            | 1.02-1.03 s        | 1.14-1.18 s        | 5.2 s      | 5.2-5.3 s  |
| Filler and stand-ins | On             | 0.14-0.15 s        | 0.34-0.37 s        | 5.1 s      | 5.3-6.4 s  |
| Filler and stand-ins | Off            | 0.64 s             | 0.77-0.85 s        | 5.1 s      | 5.2-5.3 s  |

The owner accepted the cost: first output comes about 0.4 to 0.5 s later.
Frame threads hold one frame per thread, and x264 starts 1.5 threads per
processor, at most 34 at 1080p, so a larger machine waits longer. Forcing 34
threads here gave 1.1 to 1.7 s. Even that fits every limit:

- A first process has the 12 s startup timeout, and stays inside spec 0006's
  2,000 ms initial tune drift.
- A prepared black tail, filler, or stand-in starts 3 s before its boundary
  ([ADR 0016](0016-prepared-ffmpeg-process.md)).
- A stand-in for a stalled item ([ADR 0020](0020-failed-item-stand-in.md))
  reached the viewer 6.5 s after the item's last packet, rather than 6.0 s,
  within the roughly ten seconds of backlog.

It does not make an overloaded machine keep up. Each 1080p process here needs
one to two cores, so several channels beside 12 busy loops can still fall
behind; a single channel does not.

## Amendment 2026-12-23: A Start Its Sound Follows

**When no sound follows the tenth-newest keyframe before the next one, the
replay starts one keyframe earlier**, or one later when that keyframe is the
oldest retained. The backlog stays about ten seconds, and the shared signal
and viewers already watching are untouched.

A program ends at any point in its last GOP, so its last keyframe may have
only a few frames after it and no sound, which the muxer writes several frames
at a time. mpegts.js, which plays TV in the browser, sends nothing on until it
has both picture and sound. Started there, it held those frames until the next
program's sound arrived, by which time it had switched to that program's
picture size. The browser could not decode them, and TV said **This browser
can't play the broadcast.** Sound before the second frame does not help,
because mpegts.js drops it.

Replayed in Chromium from real FFmpeg output, asking the join point every 20 ms:

| Recording          | Size changes with such a start | How long tunes landed on it |
| ------------------ | ------------------------------ | --------------------------- |
| 24 fps to 24 fps   | 22 of 80                       | 1.16 s                      |
| 30 fps to 30 fps   | 21 of 80                       | 1.16 s                      |
| 24 fps to 25 fps   | 22 of 80                       | 1.16 s                      |
| 24 fps, small size | 63 of 160                      | 0.68 s                      |

It came about nine seconds after the change. Of those 128 starts, 126 never
played; with this rule all 128 did, for about a second more backlog.

Tuning again from TV was the alternative. The failure shows within about 0.2 s,
so an immediate second try joins the same keyframe, and waiting out the window
would delay the message for a broadcast that really cannot play.

Two rarer cases remain. A program whose sound ends more than a second before
its picture has no sound near its end to start from. And a channel's first
viewer, tuning in within the last half second of an item that starts without a
backlog, is already watching before there is another keyframe to choose;
tuning again plays.
