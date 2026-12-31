# 0016 A Prepared Item's FFmpeg Process Starts Ahead And Holds Its Output

## Status

Accepted on 2026-10-18. Settles the question
[spec 0006](../specs/features/001-mvp/specs/0006-signal-packager.md) left to
the compatibility spike: whether preparing the next playout item uses a second
FFmpeg process. Keeps [ADR 0008](0008-shared-active-channel-stream-workers.md)'s
rule of one committed pipeline and at most one prepared item per channel.

Amended on 2026-10-28: a prepared process that fails or stays silent before
its commit no longer fails the session there, and a committed one no longer
fails it either; the session airs a stand-in until the next commit. See
[ADR 0020](0020-failed-item-stand-in.md).

Amended on 2026-10-28: splices also shift each process's PTS, DTS, and PCR
onto one forward timeline, not only its continuity counters. See
[ADR 0021](0021-continuous-splice-timestamps.md).

Amended on 2026-12-27: a process started less than a lead before its boundary
still pauses delivery for its startup, but no longer loses that time from the
end of its own item. See
[ADR 0018](0018-join-backlog.md#amendment-2026-12-27-reading-ahead-by-the-startup).

Amended on 2026-12-28: a schedule entry's program segments and clips are each a
playout item with its own process, still one prepared at a time. Each clip, and
each segment of a program with a break inside it, lasts at least the prepare
lead unless a cut shortens it, so the process after it gets its full lead. See
[ADR 0025](0025-breaks-inside-a-schedule-entry.md).

Amended on 2026-12-29: a prepared process that never aired is killed, not asked
to finish. Only one preparation may exist, so a cut inside the lead waits for
the old one to stop, and FFmpeg first encodes every frame it holds. At 1080p
beside 24 busy loops on 12 processors that wait took 1.5 to 1.6 s, which put
the special past its one-second tolerance.

Amended on 2026-12-30: delivery still pauses for about three seconds before
every boundary, and that pause freezes nobody by itself. What a late item costs a
viewer is recorded with it. No behavior changed. See
[the amendment](#amendment-2026-12-30-the-pause-before-a-boundary).

Amended again on 2026-12-30: a prepared process that fails before its commit is
replaced by a held stand-in at once, and one that has written nothing by its
commit gets a card after five seconds of silence. See
[ADR 0020](0020-failed-item-stand-in.md#amendment-2026-12-30-a-card-before-the-viewer-runs-out).
Since amended: one that crashed is started over once first. See
[that amendment](0020-failed-item-stand-in.md#amendment-2026-12-30-a-process-that-keeps-crashing).

## Context

A signal session serves one channel's broadcast from successive FFmpeg
processes, one per playout item. Until now a preparation only validated the
next item; its FFmpeg process started at the commit, at the boundary. FFmpeg
needs about 1.7 seconds on the reference hardware to open the input, start
its encoders, and emit its first usable packets
([spike measurements](../knowledge_base/plex-signal-spike.md)), so every
boundary, between programs and into or out of filler, paused delivery for
that long. Plex tolerated the pause, but a viewer saw a freeze at every
transition, most visibly on filler and black-tail boundaries where the
picture is static.

Starting the next process early and forwarding it live would not help: every
process paces its reads at wall-clock speed from its media offset, so a
process started early runs ahead of the schedule by its lead minus its
startup time, and the item would end that much early.

## Decision

- **`prepare()` starts the item's FFmpeg process at once and holds its
  output.** The session attaches the process to a bounded held output
  instead of the broadcast and returns as soon as the process is started, so
  the worker's commit at the boundary switches to a process that is already
  producing packets. Readiness is observed while the output is held, never
  awaited by the worker: a commit made before the process is ready, as at a
  cut learned late, goes ahead and pays the startup once, as every commit
  did before.
- **`commit()` releases the held output after the previous process's
  finished packets, then forwards live.** The viewer receives the held span
  at the boundary and the item from there in real time, so the broadcast
  still advances at wall-clock speed; delivery runs ahead of the clock by at
  most the lead minus the startup time, which the player buffers. Continuity
  counters are rewritten where packets reach the output, whether held or
  live, so the splice is seamless to a decoder.
- **`discard()` stops the process and drops what it held.** A failed stop
  leaves the preparation outstanding so a retry finishes it.
- **The worker's prepare lead is how far ahead the process starts.** The
  server uses 3 seconds, the measured startup with margin; the held span is
  the difference. A short item that finishes before its boundary is released
  whole at the commit.
- **Preparation stays bounded and revocable.** A prepared process that
  fails, or stays silent past the readiness timeout counted from its start,
  is stopped while the airing item plays on, and its commit then fails the
  session, as a process that could not start did; once committed, the same
  silence fails the session directly. (Since amended: both air a stand-in.) Held output past its limit fails the
  session, so a lead far longer than intended can never grow memory without
  end.
- **A cut learned inside the lead, and a stale-selection recovery, still pay
  the startup once.** Only a boundary known at least a lead ahead is
  seamless; a reservation saved to start now is such a cut.

## Consequences

- Transitions between programs, filler, and black tails no longer pause the
  signal when the boundary is known a lead ahead. Delivery does pause
  [before the boundary](#amendment-2026-12-30-the-pause-before-a-boundary),
  while the viewer plays media already sent.
- Two FFmpeg processes run side by side for up to the lead at every
  boundary, so peak CPU rises briefly; memory for held output is bounded.
- Logs report `signal_prepared_item_ready` when the next process is ready
  and `signal_transition_committed` at the commit; the former
  `signal_committed_item_ready` is gone.
- `npm run test:ffmpeg` is the evidence that real processes splice cleanly;
  the glossary's **Signal preparation** now names the held process.

## Amendment 2026-12-30: The Pause Before A Boundary

**Every program finishes sending early, and nothing more is sent until its
boundary. The viewer already holds what plays meanwhile.** The pause was known:
[ADR 0018](0018-join-backlog.md) gives 1.5 to 3.4 s, and
[ADR 0025](0025-breaks-inside-a-schedule-entry.md) and
[the break splice spike](../knowledge_base/break-splice-spike.md#delivery)
2.5 to 3.4 s. This amendment adds what sets its length and what a viewer holds
across it.

A prepared process starts 3 s ahead and `-re` reads its first half second at
once, so it reads its last frame about 3.5 s before its boundary. The pause is
that, less FFmpeg's startup and the time to encode the frames still held:

| File, on the reference machine, by its FFmpeg alone | Pause |
| --------------------------------------------------- | ----- |
| 320x240, 10 or 24 fps, as long as its program       | 3.4 s |
| 1080p, 24 fps, as long as its program               | 3.0 s |
| 1080p, 24 fps, longer than its program              | 2.6 s |
| 320x240, 10 fps, longer than its program            | 2.2 s |

- **A small picture pauses longer**, because its last frames take almost no time
  to encode.
- **So does a file that ends with its program.** FFmpeg's decoder holds a frame
  for each of its threads and lets them go at the file's end. In a longer file it
  must first read that many frames past the program's end. With one decoder
  thread the longer files paused as long as the others.
- **At a low frame rate the next item was also late.** FFmpeg holds back a
  number of frames, not of seconds: one for each decoder thread, and more in
  x264, whose threads grow with the picture. A 320x240 program at 10 fps gave its
  first output 2.9 s after its start and reached the viewer 0.19 s late, which
  made the pause 3.5 s, within the 3.3 to 3.6 s the health checks measured. At
  1080p the first output took 4.0 s, and through a signal session the program
  was 1.3 s late at 10 fps, 0.7 s at 12 fps, and 0.08 s at 15 fps. The viewer
  lost that once, not at every boundary. It is still late: decoding with two
  threads made the 1080p programs on time or 0.2 s late, but a tune 35 s into a
  4K 10-bit HEVC file at 10 fps then took 12.1 to 12.3 s instead of 5.9 s, past
  the server's 12 s limit, because those threads must also decode everything from
  the keyframe before the tune. So the threads are left alone. At 1080p and
  10 fps nothing was sent for 4.4 s at such a boundary, near the five seconds
  that start a card, and a machine with more processors holds back more frames.
  A card started there is dropped unseen if the program arrives within the 1.2 s
  the card needs to start, and airs for a moment otherwise.

In hand is media received and not yet played, for a player that starts on its
first bytes. With 1080p at 23.976 fps, x264 and an ordinary bitrate:

| Viewer                                                   | Least in hand | Froze                      |
| -------------------------------------------------------- | ------------- | -------------------------- |
| First, tuned 15 s into a program                         | 12.1 s        | No                         |
| Later, tuned 2.5 s before a boundary, as the pause began | 7.6 s         | No                         |
| The same, in a run of 3.1 s clips                        | 4.9 s         | No                         |
| Second, tuned 1 s after a first at a program's start     | 1.0 s         | No                         |
| Second, tuned 2 s after a first in off-air time          | 0.5 s         | No                         |
| Second, tuned 2 s after a first in a black-tailed item   | 0.4 s         | No                         |
| First, tuned at its program's start                      | 0.3 s         | No                         |
| First, tuned in off-air time                             | 0             | 0.8 s, before the boundary |
| First, tuned into a program with a black tail            | 0             | 0.4 s, before the boundary |

- **The first viewer has little in hand wherever the channel has no backlog to
  give**: at a program's start, just after a break when the program comes back
  ([ADR 0018](0018-join-backlog.md#amendment-2026-12-30-no-backlog-from-before-a-break)),
  and anywhere in off-air time or a program with a black tail. A later viewer gets only what the channel has sent so far, so a
  second viewer soon after the first has little too.
- **A later viewer gets ten keyframes, not ten seconds.** Tuning as the pause
  begins leaves the least at the boundary, and clips of 3.1 s each carry four
  keyframes. Above about 12 Mbps the 16 MiB retained holds less than ten
  seconds: in a run with a noisy picture, whose bitrate was not recorded, a
  viewer who tuned 1 s before a boundary held 5.0 s at it.
- **Boundaries that are met do not add up.** The lowest point is how far the
  viewer plays behind the schedule, and the next item arrives at the boundary,
  so it is the same at every one. An item that is late takes its lateness from
  what the viewer holds, and the runs below show it staying lost.
- **Unreadable clips in a row added up, until each card started ahead.** With
  each clip's card started cold at its commit, a viewer with 8.6 s in hand as six
  unreadable 3 s clips began was down to 3.4 s after them, and never got it back.
  Now each card is held ready about 2.2 s before its boundary, as a missing
  file's was, and the same viewer never had less than the 7.6 s of any boundary
  ([ADR 0020](0020-failed-item-stand-in.md)).
- **A held process that dies just before its boundary still costs one card's
  start.** (Since amended: a crashed one costs its own second start instead.)
  Its card came 1.2 s after the boundary, so a pause of 2.8 s became 4.0 s.
  Viewers with a backlog kept 7.6 s or more on a quiet machine, 7.0 s beside 24
  busy loops, and 4.5 s with the noisy picture. None of them had tuned as the
  pause began, which would leave about 6 s (inferred, not measured). The one tuned at a program's
  start froze: 0.1 s in all, 0.8 s with FFmpeg held to 2 processors, and 2.2 s
  beside 24 loops.
- **An item slow to open got no card, until its silence was counted too.** The
  stall watch started only once an item had written something. A file that took
  6 s to open, as on a sleeping disk, left 7.7 s without output and no card, and
  a viewer who tuned 2.5 s before went from 7.6 to 2.6 s in hand. By the code,
  and not measured, a file that never opened got its card only when its 15 s to
  become ready ran out: 12 to 14 s after the boundary, 14 s when the mount does
  not answer the 2 s media check either, plus the card's own start. That is longer
  than any backlog of ten seconds. Now either file's card starts five seconds
  after the last output, about 2.2 s after the boundary, and airs 1.2 s later.
  The same viewer kept 3.8 s, or 1.0 to 1.1 s in a run of 3.1 s clips.
- **A busy machine shortens the pause**, because the program finishes later.
  Beside 24 busy loops it was 0.1 to 1.0 s. The next item can then be late
  instead, by up to 1.4 s here. The viewer tuned at a program's start froze for
  1.1 s in all, about 0.6 s of it at a late boundary; nobody with a backlog had
  under 3 s.
- **The pause itself cuts no viewer off.** The broadcast ends when a transition
  is 8 s late ([ADR 0018](0018-join-backlog.md)), or when a card on the air
  fails or hangs ([ADR 0020](0020-failed-item-stand-in.md)), and a pause is neither. How
  long Plex waits was not measured.
- **Release 1.0.0 paused the same way**, for 2.6 s in the same runs. The
  exception was the first boundary after a tune, where its program ran late and
  lost its end.
- **Removing the pause was not worth it.** A shorter lead leaves less time for a
  slow start, which does freeze the picture. Pacing each program's output at the
  clock would hold back media a viewer is better off having.
