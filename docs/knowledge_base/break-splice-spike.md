# Break Splice Spike

Measured on 2026-12-27 for
[breaks and branding spec 0004](../specs/features/006-breaks-and-branding/specs/0004-breaks-and-the-clock.md),
at commit `a5b83cc`. The spike code was thrown away.

## Question

A break puts several short clips inside one show. Should each clip be its own
FFmpeg process, as every playout item is today, or should one process air the
whole break?

## Answer

**One process per clip.** Both ways played without a freeze or a resync in
Chromium and Firefox, and cost the same processor time. They differ when a clip
is missing: one process per clip loses that clip, and one process per break
loses the whole break.

One fault shows both ways. The first break after a cold tune cuts off the last
two seconds of the show before it. See
[the fault](#the-fault-both-ways-share).

## Findings

| What was compared                                 | One process per clip                            | One process per break                           |
| ------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------- |
| Chromium 153.0.8010.12, two recordings            | **Pass**: no freeze, error, or seek at a splice | **Pass**: no freeze, error, or seek at a splice |
| Firefox 155.0, two recordings                     | **Pass**: no freeze, error, or seek at a splice | **Pass**: no freeze, error, or seek at a splice |
| Plex                                              | Checked by the owner at the end of the run      | Checked by the owner at the end of the run      |
| Longest one picture stayed at a splice            | 0.10 s                                          | 0.20 s                                          |
| Splices for a four-clip break                     | 5                                               | 2                                               |
| Prepared process ready before its boundary        | 0.75 to 1.58 s                                  | 0.82 to 0.93 s                                  |
| FFmpeg decode of the first recording              | Clean, one canvas throughout                    | Clean, one canvas throughout                    |
| Longest hole in the sound after the first splice  | 15 ms                                           | None                                            |
| Timeline growth from the first splice to the last | 109 ms                                          | 30 ms                                           |
| Processor time per second aired                   | 3.7 s                                           | 3.7 s                                           |
| Most memory, both FFmpeg processes                | 1.44 GB                                         | 1.52 GB                                         |
| One clip of three missing                         | The card for that clip's 15 s; the others aired | The card for all 45 s                           |

### Delivery

- **Delivery does pause, before a splice and not after it.** A prepared
  process starts three seconds ahead
  ([ADR 0016](../adrs/0016-prepared-ffmpeg-process.md)), so it also finishes
  about three seconds before its boundary. Nothing is sent until the next
  commit releases what was held. The pause was 2.5 to 3.1 s before each splice
  that ended a clip, and 1.8 s before the one that ended the whole break.
- **The viewer never runs short.** Each commit first sends the media that
  covers the next pause. In all four two-minute recordings the viewer's buffer
  stayed at or above what it held just before the break, 11.4 to 13.4 s.
- **`expectNoDeliveryPause` does not see this pause.** It looks from one second
  before a boundary, when the pause has already begun.

### Short clips

Clips of 5, 3, 2, and 5 seconds, one process each, also played cleanly in both
browsers. The process after the 2 s clip can only start when that clip starts.
It was ready 0.17 s before its boundary, and 0.12 s in an earlier run with a
heavier picture. A clip under two seconds would not leave enough time, and
delivery would then pause for the rest of the startup.

The margin can shrink with a full three-second lead too. It fell to 0.24 s
once, for a show segment of 12 s. Why was not looked into.

### Clips at their own size

With each clip on its own canvas, one process per clip, the picture changed
size five times. FFmpeg decoded the first recording cleanly.

| Browser  | Recordings | Seeks past a hole | Longest one picture stayed at a splice |
| -------- | ---------- | ----------------- | -------------------------------------- |
| Chromium | 2          | 3 of 10 splices   | 0.30 s                                 |
| Firefox  | 2          | 0 of 10 splices   | 0.20 s                                 |

Nothing froze for good, because TV seeks past the holes
[ADR 0021](../adrs/0021-continuous-splice-timestamps.md) describes. On the
show's canvas there were no holes and no seeks. This supports the spec's rule
that clips air on the show's canvas.

### The fault both ways share

The show was tuned mid-program and its break was due at 50.0 s into the file.
The last frame aired was 47.97 s, and the show came back at 50.01 s, so the
viewer lost two seconds of it.

- It happens only to a session's first process, the one a cold tune starts.
  The boundary cuts that process while its last two seconds are still
  unwritten. The sound also has a hole of 170 to 190 ms there.
- A show segment that was prepared ahead lost nothing. It ended on frame 1198
  and came back after the break on frame 1199.
- The same cut happens today at the end of a program, where it would cost the
  last seconds of the credits. In the middle of a show it is easier to notice.

Which part of the first process's startup costs the two seconds was not
measured.

## Method

- **Signal**: production's channel stream manager and FFmpeg packager, FFmpeg
  6.1.1-3ubuntu5, software encoding, on an AMD Ryzen 5 1600X. The prepare lead
  was 3 s and the recovery window 2 s, as in the server.
- **Schedule**: a 1920x1080 show at 23.976 fps, tuned 30 s in; 20 s later a
  break; then the show from where it left. Each recording is about two minutes
  long, and each way was recorded twice.
- **Clips**, all 4:3 with film grain added:

  | Clip | Length | Picture                           | Sound       |
  | ---- | ------ | --------------------------------- | ----------- |
  | 1    | 15.0 s | MPEG-2, 720x480 DVD pixels, 29.97 | AC-3 stereo |
  | 2    | 20.4 s | MPEG-4, 512x384, 23.976           | MP3 mono    |
  | 3    | 30.0 s | H.264, 640x480, 25                | AAC mono    |
  | 4    | 15.0 s | H.264, 480x360, 29.97             | AAC mono    |

- **One process per break**: all four files as inputs, each fitted to the
  show's canvas and rate, joined by FFmpeg's `concat` filter, and paced by
  `arealtime` on the joined sound, as a black tail is.
- **Buffer**: how far the newest video timestamp delivered was ahead of
  wall-clock time since the viewer's first byte.
- **Browsers**: TV in the built web app, with mpegts.js 1.8.2, read each
  recording over HTTP at the pace it was recorded. Both were Playwright's
  headless builds, 1243 and 1543. Each picture shown was timed with
  `requestVideoFrameCallback`, and the player's clock was read every 50 ms.
- **Not a signal fault**: FFmpeg reported one repeated timestamp in the
  recording with a missing clip. It sits inside clip 1, whose generated file
  has a jump in its own sound, 10.6 s in. The same jump is in every recording.

## Sources

- FFmpeg 6.1 filter manual, `concat`: every segment needs the same picture
  size, and shorter sound is padded with silence. `realtime, arealtime`: they
  slow filtering to match real time approximately.
- [Surround in the browser](surround-browser-check.md) and
  [the native canvas spike](native-canvas-spike.md), for the method and the
  earlier browser results.

## Implications For kraziTV

- CLOCK-002 should choose one process per clip. It keeps one playout item to
  one FFmpeg process, so the stand-in and the prepared process work on a clip
  as they do today.
- CLOCK-014 asserts that the show resumes at the frame it left. That holds for
  a prepared segment and fails for a session's first process. The fault needs a
  ticket of its own before then, or a known limit in the ADR.
- CLOCK-014 also asserts no pause longer than a frame. Delivery cannot meet
  that, so the test should check the viewer's buffer, or the timestamps, instead.
- Bumpers of three seconds and up are safe. A clip under two seconds is not.

## Open Questions

- Plex, which the owner watches at the end of the run.
- Hardware encoders. Only software was measured.
- Many breaks in a row. The timeline grew about 27 ms at each splice after the
  first, so a viewer who stays tuned slowly falls further behind the live edge.
  Nothing suffered from it in two minutes.
