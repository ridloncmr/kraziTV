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
every boundary, and that pause freezes nobody. No behavior changed. See
[the amendment](#amendment-2026-12-30-the-pause-before-a-boundary).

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
  silence fails the session directly. Held output past its limit fails the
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
boundary. The viewer already holds what plays meanwhile.** Health checks
measured pauses of 3.3 to 3.6 s, with and without load.

A prepared process starts 3 s ahead and `-re` reads its first half second at
once, so it reads its last frame up to 3.5 s before its boundary. While it airs,
x264 holds back about two seconds of that. At the end it lets go of
everything, so the pause is 3.5 s less FFmpeg's startup and the time to encode
those last frames. The next process has output ready throughout, held for the
boundary. Sending it sooner would only move the pause.

Measured through a signal session on the reference machine with 1080p at 23.976
fps and x264. In hand is media received and not yet played, for a player that
starts on its first bytes:

| Viewer                                | Pause | 5 s before | Lowest, at the boundary | 0.1 s after |
| ------------------------------------- | ----- | ---------- | ----------------------- | ----------- |
| First, tuned 15 s into a program      | 2.6 s | 13.2 s     | 12.1 s                  | 13.3 s      |
| Later, tuned 1 s before the boundary  | 1.0 s | -          | 9.0 s                   | 10.2 s      |
| First, tuned at its program's start   | 2.6 s | 1.4 s      | 0.3 s                   | 1.5 s       |
| The same, through clips of 3, 5, 3 s  | 2.6 s | 0.4 to 2.4 | 0.3 to 0.4 s            | 1.5 to 1.7  |
| The same, FFmpeg held to 2 processors | 2.5 s | 2.3 s      | 0.2 s                   | 2.2 s       |

A program whose file ends with it paused for 2.9 s. The health checks' longer
pauses came from a small 10 fps file and were not reproduced here.

- **The lowest point does not depend on the pause.** It is how far the viewer
  plays behind the schedule: the tune's length, plus any backlog. The next item
  arrives at the boundary, before that viewer needs it. So more boundaries,
  as breaks bring, do not add up.
- **A busy machine shortens the pause**, because the program finishes later.
  Beside 24 busy loops it was 0.1 to 1.0 s. The next item can then be late
  instead, by up to 1.4 s here, and that does use up what a viewer holds. The
  viewer tuned at a program's start froze for 1.1 s in all, about 0.6 s of it
  at a late boundary; nobody with a backlog had under 3 s.
- **A held process that dies just before its boundary makes the pause longer.**
  Its card starts cold at the commit, so 2.8 s became 4.0 s, and only the part
  after the boundary, 1.2 s, uses up what a viewer holds. Viewers with a backlog
  kept 7.6 s or more, or 7.2 s beside 24 loops. The one tuned at a program's
  start froze: 0.1 s in all, 0.8 s with FFmpeg held to 2 processors, and 2.2 s
  beside 24 loops.
- **No viewer is cut off for a pause.** After five silent seconds the card airs
  ([ADR 0020](0020-failed-item-stand-in.md)), and the broadcast ends only when a
  transition is 8 s late ([ADR 0018](0018-join-backlog.md)). How long Plex waits
  was not measured.
- **Release 1.0.0 paused the same way**, for 2.6 s in the same runs. The
  exception was the first boundary after a tune, where its program ran late and
  lost its end.
- **Removing the pause was not worth it.** A shorter lead leaves less time for a
  slow start, which does freeze the picture. Pacing each program's output at the
  clock would hold back media a viewer is better off having.
