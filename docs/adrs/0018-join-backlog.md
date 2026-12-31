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
program ends before its sound and picture overlap. See
[that amendment](#amendment-2026-12-23-a-start-where-sound-and-picture-overlap).
Amended on 2026-12-25: that overlap needs three frames after the sound, not
one. See [the amendment](#amendment-2026-12-25-three-frames-after-the-sound).
Amended on 2026-12-27: a process without a full lead also bursts the media its
own startup would lose. See
[the amendment](#amendment-2026-12-27-reading-ahead-by-the-startup).
Amended on 2026-12-29: the transition recovery window and write-authority wait
are 8 s, not 2 s. See
[the amendment](#amendment-2026-12-29-eight-seconds-to-cross-a-boundary).
A second amendment that day starts the viewers who waited for a broadcast to
start at its beginning, not at the tenth-newest keyframe. See
[that amendment](#amendment-2026-12-29-a-first-viewer-starts-at-the-beginning).
A third sets how fast FFmpeg 8 makes up lost time. See
[that amendment](#amendment-2026-12-29-letting-ffmpeg-8-catch-up).
Amended on 2026-12-30: the backlog a first process bursts stops where the item
it starts in begins, not only where its file does. See
[the amendment](#amendment-2026-12-30-no-backlog-from-before-a-break).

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

## Amendment 2026-12-23: A Start Where Sound And Picture Overlap

**When sound and picture do not overlap between the tenth-newest keyframe and
the next one, the replay starts one keyframe earlier**, or one later when that
keyframe is the oldest retained. They overlap when sound follows the second
frame and enough frames follow that sound: one as first decided, three since
[the next amendment](#amendment-2026-12-25-three-frames-after-the-sound). The backlog stays about ten
seconds, and the shared signal and viewers already watching are untouched.

A program ends at any point in its last GOP, so its last keyframe may have
only a few frames and little or no sound after it. mpegts.js, which plays TV
in the browser, sends nothing on until it has both picture and sound, and
drops sound that comes before the second frame. When the next program had
another picture size, TV failed there in one of two ways:

- **No sound after the second frame.** mpegts.js held the old frames until the
  next program's sound arrived, by which time it had switched to that
  program's size. The browser could not decode them, and TV said **This
  browser can't play the broadcast.**
- **Sound, but no frame after it.** The browser kept only the frames before
  the last one, so the sound began where that picture ended. TV showed the
  first frame, its clock stopped at about three seconds, and no message
  appeared. TV skips holes in the picture (ADR 0021), but it finds them where
  picture and sound are both buffered, and here that is only after the hole.

Measured with ADR 0021's small sound packets, at 90 size changes for each of
ten recordings of real FFmpeg output. The join point was asked every 20 ms,
and each start without an overlap was played twice in Chromium, with and
without this rule. The table covers the one-frame rule and only the starts it
moved, not the starts it accepted:

| Old program                         | Starts without an overlap | Of those, never played before | Never played now |
| ----------------------------------- | ------------------------- | ----------------------------- | ---------------- |
| x264 with B-frames, 24, 30, 60 fps  | 19 of 270                 | 9                             | 0                |
| x264 `zerolatency`, 24, 30, 60 fps  | 16 of 270                 | 13                            | 0                |
| Graphics chip (VAAPI), 24, 30, 60   | 18 of 270                 | 15                            | 0                |
| Graphics chip, silent sound, 30 fps | 40 of 90                  | 2                             | 0                |

Tunes landed on such a start for 0.7 to 1.0 s, about nine seconds after the
change. Silent sound still shares packets, so it leaves many more of these
starts, most of which would have played; moving those viewers costs only about
a second more backlog. Before small sound packets, 128 of 400 size changes
left a start with no usable sound.

Tuning again from TV was the alternative. The message shows within about
0.2 s, so an immediate second try joins the same keyframe, and waiting out the
window would delay the message for a broadcast that really cannot play. The
freeze shows no message to react to.

Two rarer cases remain under either rule. A program whose sound ends more than a second before
its picture has no sound near its end to start from. And a channel's first
viewer, tuning in within the last half second of an item that starts without a
backlog, is already watching before there is another keyframe to choose;
tuning again plays.

## Amendment 2026-12-25: Three Frames After The Sound

**Sound and picture count as overlapping only when three frames follow the
first sound after the second frame.** Everything else in the amendment above
stands: a start without an overlap moves one keyframe earlier, or one later
when it is the oldest retained, and never further.

One frame was not enough. A review played starts the one-frame rule accepted,
where the old program left three frames, and 25 of 216 plays froze on the
first frame with no message. The same cuts started one keyframe earlier froze
in 0 of 216. The freeze is intermittent, which is why playing a start once or
twice had missed it.

Where the picture changes size, the browser can lose the old program's last
two frames. mpegts.js holds a frame until the next one gives its length, and
holds another when a network read ends between the two. It sends both after
the new size, where they cannot be decoded. The third frame is margin, because
mpegts.js rounds times to milliseconds and a shorter overlap can round to
nothing.

Simulated with mpegts.js's own demuxer and remuxer on nine recordings at 24,
30, and 60 fps, with a network read ending at the worst frame or sound
boundary:

| Frames after the sound | Least overlap of picture and sound |
| ---------------------- | ---------------------------------- |
| One                    | none; sound starts 20 ms too late  |
| Two                    | 1 ms                               |
| Three                  | 18 ms                              |

The cost is that more viewers start about a second further back, Plex's
included: 418 of 3,905 simulated program endings moved the start, against 219
with the one-frame rule.

The three-frame rule itself has not been played in a browser. The evidence is
the review's replays of the earlier starts it now chooses, and the simulation.

## Amendment 2026-12-27: Reading Ahead By The Startup

**A program's process reads 3.5 s ahead of its airtime, or 1.5 s when it uses
`zerolatency`, and bursts whatever part of that its lead does not cover.** A
process prepared with the server's full 3 s lead already gets the 3.5 s, because
`-re` reads its first half second at once. A tune has no lead, so a session's
first process bursts the backlog and 3.5 s more, or 1.5 s alone when it starts
at its media's beginning. Where the process starts in its media, how long its
output runs, and when the tune answers are unchanged.

The backlog alone was not enough. `-re` holds real time from the first read and
never makes up for FFmpeg's startup or the frames x264 holds back, so the
process stayed behind the schedule until the boundary cut it, and every cold
tune lost the end of its first program.

Measured through a signal session on the reference machine, 1080p at 23.976
fps, with a boundary 8 s after the tune unless the table says otherwise:

| Program before the boundary               | Lost before | Lost now |
| ----------------------------------------- | ----------- | -------- |
| First, tuned 15 s in                      | 1.9 s       | None     |
| First, tuned 4 s before its boundary      | 1.9 s       | None     |
| First, tuned at its start                 | 0.8 s       | None     |
| Not first, started 50 ms before it was on | 2.0 s       | None     |

- **An item the encoder cannot make well ahead of real time can still lose its
  end when a boundary comes within a few seconds of a cold tune.** The tune
  answers with the backlog, and the program's end is encoded after it. Frame
  rate and size, other load, and the processor all decide how far ahead the
  encoder gets, so this is not only a slow machine's limit. Measured on 1080p,
  tuned 15 s in:

  | Program and machine                | Boundary after the tune | Lost            |
  | ---------------------------------- | ----------------------- | --------------- |
  | 60 fps, all 12 processors          | 4 s                     | 3.1 to 3.2 s    |
  | 60 fps, noisy picture, all 12      | 5 s                     | 2.5 to 2.7 s    |
  | 60 fps, noisy picture, all 12      | 8 s                     | None            |
  | 60 fps, all 12, busier             | 6 s                     | 1.4 s and 3.8 s |
  | 30 fps, all 12, busier             | 4 s                     | None to 2.0 s   |
  | 23.976 fps, held to two processors | 5 s                     | 3.6 s           |
  | 23.976 fps, held to two processors | 8 s                     | None            |

  A graphics chip shared with other programs does the same. 1920x802 film at
  23.976 fps, tuned 4 s in with a boundary 4 s later, lost nothing with the
  chip to itself, about 0.1 s beside one other full-speed 1080p encode, and 3 s
  beside two. Beside three, the tune answered about 4.3 s in, after the
  boundary.

  A tune that answers after the boundary shows none of the first program.
  Programs lost about as much before this amendment, and reading further ahead
  cannot help, because the encoder is already working flat out. A shorter
  backlog would, but every viewer who tunes in near a program's end would then
  have less in hand, so the backlog stays as it is.

  Traced on 2026-12-29: on a busy machine this loss is FFmpeg's, in starting
  and encoding. 1080p film at 23.976 fps, tuned 15 s in on the reference
  machine, one tune a row:

  | Busy loops beside it | Boundary after the tune | Caught up with the schedule | Lost  |
  | -------------------- | ----------------------- | --------------------------- | ----- |
  | 6                    | 8 s                     | 6 s after the tune          | None  |
  | 12                   | 8 s                     | Not before the boundary     | 5.6 s |
  | 12                   | 20 s                    | 12 s after the tune         | None  |

  FFmpeg started within 25 ms of the tune, and kraziTV's event loop was never
  held for more than 75 ms. The same command run by itself beside the same
  twelve loops missed too: it was 4.8 s behind after 8 s, and 1.4 s behind after
  20 s in a second run. In the first run it was 0.9 s closer to the schedule
  than the session was, and one run of each cannot say why.

  How long the lead holds was measured in two tunes with a boundary 20 s after
  them, one beside six loops and one beside twelve. Each caught up, then stayed
  about 1.5 s ahead until its program was all encoded.

  **Catching up does not make a process safe for good.** The same film tuned at
  its start, with a boundary 40 s later beside 24 loops, was traced five times.
  Each caught up within 8 s, about level with the schedule. Four stayed within
  half a second of it and lost nothing. The fifth fell behind again, at
  worst 1.9 s behind, 27 s after the tune, and lost 0.7 s.

- **It must stay under the 5 s that marks an airing process as stalled**
  ([ADR 0020](0020-failed-item-stand-in.md)). At 8 s, a program finished so
  early that the offline card aired for its last second and a half.
- **The lead is measured, not assumed.** Each program carries the instant its
  media offset is due, and the packager compares it with the clock as it starts
  the process. So a cut learned late, a stale recovery, a clip too short to
  prepare the next one in time, and a software retry
  ([ADR 0023](0023-software-retry-for-hardware-items.md)) are all covered,
  with no rule of their own.
- **Every program now runs ahead as a prepared one always has**, by its lead
  or burst less its startup, about 1.5 s on this machine and more on a
  graphics chip, which holds back fewer frames. Its output therefore ends early
  and delivery pauses until the boundary, as
  [ADR 0016](0016-prepared-ffmpeg-process.md) already accepts. The viewer banked
  that media when it was sent.
- **A cut learned after that media was sent airs that much past the cut**, before
  what follows it. That is why the `zerolatency` figure is shorter. At 2 s, a
  program tuned at its start aired a full second past a late cut; at 1.5 s,
  about half a second. Both are for the reference machine's 12 processors. Fewer
  processors hold back fewer frames, so more has been sent by the cut. Measured
  on 2026-12-30 at 1.5 s, on the same machine with FFmpeg held to some of its
  processors, as how much aired past the cut in three runs each (12 processors
  at 6 s: one run):

  | Processors | Cut 3 s after the tune | Cut 6 s after the tune |
  | ---------- | ---------------------- | ---------------------- |
  | 12         | 0.50 to 0.53 s         | 0.50 s                 |
  | 4          | 1.17 s                 | 1.17 to 1.20 s         |
  | 2          | 0.53 to 0.63 s         | 1.27 to 1.30 s         |

  With two, the encoder is still catching up 3 s after the tune.

- **A special cancelled just before its cut, which the worker notices only at or
  after that instant, restarts the program on air and repeats about 2 s of it**,
  a length reasoned from the read-ahead and the restart's startup, not measured.
- **A machine with about 24 processors or more can still lose a little** of a
  program tuned at its very start. There x264's frame threads alone hold up to
  1.4 s of film, so the 1.5 s may fall a few tenths short.
- **A black tail still delays its own program.** Its real-time filter undoes a
  burst, so a tuned or late program whose black tail is shorter than the
  startup, about a second, still loses the difference.

## Amendment 2026-12-29: Eight Seconds To Cross A Boundary

**A transition may commit up to 8 s after its boundary, and its wait for write
authority is as long.** Both were 2 s. A scan's commit holds the server's one
database connection from start to end, and saving 20,000 new matched files took
2 to 4 s. When a program ended inside that, the worker gave up and every viewer
of the channel was disconnected.

The backlog is what makes 8 s safe. Measured through the server with real
FFmpeg at 320x240, the connection held across a boundary until 3.0, 5.0 or
7.7 s after it:

| Viewer tuned in                          | Least left in hand | Froze               |
| ---------------------------------------- | ------------------ | ------------------- |
| 12 s before the boundary, 11 s in        | 7.2 to 8.2 s       | No                  |
| 5 s before the boundary                  | 4.6 s              | No                  |
| First, 1 s into its program (7.7 s only) | None               | 1.0 s               |
| While the connection was held            | 7.1 to 10.9 s      | No; the tune waited |

- **A wait of more than about 2.4 to 4 s shows the Programming offline card.**
  The old program's FFmpeg finishes 1.5 to 3.4 s early, and five seconds of
  silence bring in a stand-in ([ADR 0020](0020-failed-item-stand-in.md)). The
  viewer sees and hears the old program to its end, then the card in silence
  for the rest of the wait, then the next program from its beginning. The
  card is also what keeps the backlog from running out.
- **The boundary after is on time.** A viewer who saw the card stays that much
  further behind the schedule.
- **A viewer with little backlog freezes**, such as the first one on a channel
  that started near a program's beginning, until the card arrives.
- **Above about 19 Mbps a wait near 8 s still disconnects every viewer.** The
  held program arrives at once, about 14 s of it, and passes each viewer's
  32 MiB queue however fast they read. For a client that reads only as fast as
  it plays, each wait leaves more of the card queued, so the limit is about
  17 Mbps for one wait, 14 for a second in a row, and 12 for a third. Above
  about 37 Mbps the same 14 s passes the 64 MiB limit on prepared output, and
  the whole session fails. These are worked out, not measured.
- **A special started now during a wait airs after up to 8 s of the program it
  replaced.** The waiting transition commits first and releases what its
  process held, and only then can the special be saved.
- **A transition that is truly stuck ends the broadcast after 8 s**, with the
  card on screen, instead of after 2 s.

## Amendment 2026-12-29: A First Viewer Starts At The Beginning

**Every viewer who waited for a broadcast to start gets all of it so far.** The
tenth-newest keyframe decides only where viewers who tune in later start. Two
things can still move the start: what the 16 MiB no longer holds is gone, and a
first keyframe whose sound and picture do not overlap is passed over for the
next one.

A tune waits for eleven keyframes, but its viewer then started at the
tenth-newest. The eleventh is usually still held back as an unfinished frame, so
the tenth-newest was the first. When FFmpeg's output arrived in larger pieces,
the eleventh was let through too, and the viewer lost the oldest second of the
backlog it had waited for. That happened in 8 of 20 tunes with the event loop
held 10 ms in every 20, and in none of 116 without. Whatever arrives while the
tune is authorized for the second time costs a viewer the same way.

- **Only the waiting viewers are affected, however many they are.** Once
  output arrives after the first of them joins, the rule is the tenth-newest
  keyframe again, even if every one of them has left by then.
- **Nobody watches further behind than this ADR already accepts.** A first
  viewer is ten seconds behind, and the length of its tune. A later one still
  starts nine to ten seconds back.
- **Memory does not change.** The server keeps the same 16 MiB either way, and a
  replay is never more than that.
- **Counting eleven keyframes for everyone was the smaller change, and was not
  taken.** It would put every later viewer a second further behind to mend a
  fault they do not have, and would still lose a second or more when the last
  piece holds further keyframes, as a still picture's can.

## Amendment 2026-12-29: Letting FFmpeg 8 Catch Up

**Where FFmpeg has `-readrate_catchup`, every program passes it, at 1000 times
real time.** FFmpeg 6 and 7 read as fast as they can until they are level with
the clock again. FFmpeg 8.0 reads at 1.05 times real time instead once it is more
than 0.3 s behind, so it needs 20 s to make up each second. The option restores
the old behavior.

Measured through a signal session on the reference machine with FFmpeg 8.0 and
7.1 in Docker, 1080p at 23.976 fps tuned 15 s in, as how much of the first
program was lost. The last three rows ran twice on 8.0 without the option, and
the pause stands in for a read that stalls:

| Machine                                 | Boundary after the tune | 8.0 without it | 8.0 with it | 7.1   |
| --------------------------------------- | ----------------------- | -------------- | ----------- | ----- |
| All 12 processors, nothing else         | 4 and 8 s               | None           | None        | None  |
| Two processors                          | 8 s                     | 2.7 and 2.8 s  | 1.3 s       | 1.1 s |
| Two processors                          | 20 s                    | 3.6 and 3.7 s  | None        | None  |
| All 12, FFmpeg paused for 3 s after 6 s | 20 s                    | 3.0 and 3.0 s  | None        | None  |

- **A quiet, fast machine showed no loss on 8.0 without it**: the 3.5 s read
  ahead covers its burst. A slower machine lost the program's end, and so did a
  stall in the middle of a program, long after its tune.
- **The two processors at 8 s lose the end on every version.** The encoder is
  already working flat out there, as
  [measured before](#amendment-2026-12-27-reading-ahead-by-the-startup).
- **The server tries the option once as it starts**, before it answers tunes,
  and gives up after 5 s. FFmpeg 6 and 7 refuse the option and fail the whole
  command, so any failure leaves it out. A check that timed out or could not
  start FFmpeg is logged as a warning and not tried again until a restart, so
  an FFmpeg 8 that was slow to answer goes without the option until then. An
  FFmpeg replaced while the server runs is noticed at its next start; until
  then, going back from 8 to 7 would stop every program from starting.

## Amendment 2026-12-30: No Backlog From Before A Break

**A session's first process never reads media from before the item it starts in.**
A program with breaks airs as segments, each starting in the file where the last
one stopped, and a promo airs an excerpt from inside a file
([ADR 0025](0025-breaks-inside-a-schedule-entry.md)). Ten seconds back in such a
file is not what aired ten seconds ago. A viewer who opened a channel just after a
break would have watched the scene before the break again, and one who opened it in
a promo would have seen 8 s from before the excerpt.

A first viewer who tunes in up to ten seconds into such an item therefore has only
that much in hand, as one who tunes in near the start of any item or clip already
does. A program with no breaks starts where its file does, so nothing changes for
it. Later viewers replay the broadcast signal itself, breaks included.
