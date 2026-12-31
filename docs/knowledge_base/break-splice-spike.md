# Break Splice Spike

Measured on 2026-12-27 for
[breaks and branding spec 0004](../specs/features/006-breaks-and-branding/specs/0004-breaks-and-the-clock.md),
at commit `a5b83cc`, with follow-up runs the same day during review. The spike
code was thrown away.

## Question

A break puts several short clips inside one show. Should each clip be its own
FFmpeg process, as every playout item is today, or should one process air the
whole break?

## Answer

**One process per clip.** Both ways played without a freeze or a resync in
Chromium and Firefox, and cost the same processor time. A missing clip does not
decide it: with the right handling, either way loses only that clip. These
reasons do:

- **An unreadable clip costs one process per break the whole break.** FFmpeg
  exits if any of its inputs will not open. Avoiding that needs a second
  mechanism, such as probing every clip first or restarting without the bad
  one.
- **A viewer who tunes in during a break gets no backlog from one process per
  break, however far in.** `arealtime` paces the joined sound from its first
  frame, which would undo a burst
  ([ADR 0018](../adrs/0018-join-backlog.md)).
- **One process per clip reuses what exists.** The media check, stand-in,
  software retry, join offset, and playout cursor all work on one item with one
  process. One process per break needs new code for a missing file, for clip
  lengths, and for joining partway.

One process per break does two things better. It has fewer splices, and a clip
whose file is cut off does not make the timeline slip. See
[bad clips](#bad-clips).

Separately, today's code cuts about two seconds or more off the end of whatever
airs before the first boundary after a cold tune. Breaks make that easier to
notice, whichever way they air. A separate fix, FIX-001, is planned for it. See
[the cold-tune loss](#the-cold-tune-loss).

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
| Longest hole in the sound at a later splice       | 15 ms                                           | None                                            |
| Timeline growth from the first splice to the last | 109 ms                                          | 30 ms                                           |
| Processor time per second aired                   | 3.7 s                                           | 3.7 s                                           |
| Most memory, both FFmpeg processes                | 1.44 GB                                         | 1.52 GB                                         |

### Delivery

- **Delivery does pause, before a splice and not after it.** A prepared
  process starts three seconds ahead
  ([ADR 0016](../adrs/0016-prepared-ffmpeg-process.md)), so it also finishes
  about three seconds before its boundary. Nothing is sent until the next
  commit releases what was held. In the two recordings of one process per clip,
  the pause was 2.5 to 3.1 s before each splice that ended a clip. With clips at
  their own size it was 3.3 to 3.4 s, the longest in any run whose clips could
  all be read. It was shorter after very short clips (1.5 to 2.6 s) and in the
  recording with the slowest tune (1.0 to 2.4 s). Before the splice that ended
  a whole break in one process, it was 1.8 s.
- **A viewer with a full backlog does not run short.** Each commit first sends
  the media that covers the next pause. In all four recordings of the two ways,
  tuned 30 s into the show, the viewer's buffer stayed at or above what it held
  just before the break, 11.4 to 13.4 s.
- **`expectNoDeliveryPause` does not see this pause.** It looks from one second
  before a boundary, when the pause has already begun.

### Tuning in during a break

A viewer who tunes in near the start of a clip, or just before one ends, has
almost nothing banked, the state ADR 0018 ties to Plex freezing after a tune.
One run of each:

| Tuned at                                    | Way       | Banked as each splice's media arrived                  |
| ------------------------------------------- | --------- | ------------------------------------------------------ |
| 1 s into a 15 s clip                        | Per clip  | 1.0, 1.0, 1.1 s                                        |
| 1 s into a 15 s clip                        | Per break | 0.2 s, at the break's only splice                      |
| 1.5 s before a clip ends, then a 5 s bumper | Per clip  | 0.0 s; the tune restarted on the bumper and took 3.4 s |
| 1.5 s before a clip ends, then a 5 s bumper | Per break | 0.2 s; the tune took 2.3 s                             |
| 1.5 s into a run of 5, 3, 2, and 5 s clips  | Per clip  | 1.1, 1.1, 1.1, 1.1 s                                   |
| 1.5 s into a run of 5, 3, 2, and 5 s clips  | Per break | 0.4 s                                                  |

The buffer ran short by at most 0.04 s with one process per clip, and 0.17 s
with one per break. These figures come from packet timestamps and arrival
times. No browser or Plex played these recordings.

No run tuned in later in a long clip. From the code, one process per clip bursts
as much of the clip as has aired, up to the 10 s backlog, so a viewer who tunes
in 12 s into a 30 s clip should get all of it.

### Bad clips

The middle clip of three 15 s clips was bad. One run of each:

| Middle clip            | One process per clip                                        | One process per break                     |
| ---------------------- | ----------------------------------------------------------- | ----------------------------------------- |
| Missing                | The card for its 15 s; the others aired                     | With handling, the same                   |
| Present but unreadable | Its 15 s lost; the others aired; the timeline slipped 0.7 s | All 45 s lost; the timeline slipped 0.8 s |
| Cut off 5.5 s in       | Its remainder lost; the timeline slipped 2.7 s              | Its remainder lost; the timeline held     |

The handling checks that each clip's file exists, puts the card in place of a
missing one, and holds every clip to its planned length. The spike's first
version had none: its media check saw only the break's first file. There, one
missing clip put the card up for all 45 s, after delivery had paused 1.35 s
across the boundary. The unreadable clip paused delivery too, for 4.3 s with one
process per clip and 1.4 s with one per break.

### Short clips

Clips of 5, 3, 2, and 5 seconds, one process each, also played cleanly in both
browsers. The process after the 2 s clip can only start when that clip starts.
It was ready 0.17 s before its boundary, but it was another clip. A clip must
last longer than the process after it takes to be ready:

| Next process                        | Prepared | Time to be ready |
| ----------------------------------- | -------- | ---------------- |
| A single clip that opened           | 36       | 1.20 to 1.99 s   |
| The show, coming back after a break | 23       | 2.09 to 2.75 s   |

So the show would have been late after a 2 s clip every time, and delivery would
have paused for the rest of its startup. **A clip needs about three seconds, the
full prepare lead.** Nothing between two and three seconds was measured.

Two other cases also ran close:

- **A boundary soon after a cold tune.** One tune took 5.9 s and its break was
  due at 8 s, so preparation began 2.1 s ahead and was ready with 0.11 s to
  spare.
- **A full three-second lead.** The margin fell to 0.24 s once, when a show
  segment of 12 s took 2.75 s to be ready. Why was not looked into.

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

### The cold-tune loss

The first boundary after a cold tune cut the end off the show in all ten of the
spike's recordings. **The loss was 2.0 to 2.9 s, and that is not a bound.** Nine
recordings lost 1.97 to 2.07 s. The tenth, whose tune was the slowest at 5.9 s,
lost 2.94 s. The sound also had a hole of 80 to 190 ms there.

This is in today's code, not the spike. The arguments the unmodified
`buildFfmpegArguments` returns lose the same amount when FFmpeg runs them alone.
Each was tuned 30 s in, except where it says otherwise, with a boundary 20 s
later:

| Process                                                       | Behind schedule (median) | Lost at the boundary |
| ------------------------------------------------------------- | ------------------------ | -------------------- |
| First, as shipped, 1080p, two runs                            | 1.98 s, 1.97 s           | 1.97 s, 1.97 s       |
| First, as shipped, 480p                                       | 1.77 s                   | 1.76 s               |
| First, as shipped, 1080p, tuned at 0 s, so no burst           | 0.89 s                   | 0.86 s               |
| Not first and not prepared, as in a recovery, 1080p           | 2.08 s                   | 1.98 s               |
| First, 1080p, with `-tune zerolatency`                        | 0.69 s                   | 0.68 s               |
| First, 1080p, with `-readrate_initial_burst` 13 instead of 10 | 1.03 s ahead             | None                 |

- **Cause**: the burst covers exactly the backlog, and `-re` then holds real
  time. Nothing makes up for startup and encoder delay, so the process stays
  that far behind until the boundary cuts it.
- **A segment prepared ahead lost nothing**, because its lead covers the delay.
  It ended on frame 1198 and came back after the break on frame 1199.
- **It is not only a session's first process.** Any process not started ahead of
  its boundary falls behind the same way: a cut learned late, or a stale
  recovery ([ADR 0016](../adrs/0016-prepared-ffmpeg-process.md)). That was
  measured with FFmpeg alone, not through a session.
- **It happens today at the end of a program**, where it costs the last seconds
  of the credits. In the middle of a show it is easier to notice.

**FIX-001 is the fix for this, and it merges before CLOCK-014.** It is a pull
request of its own, not a ticket in a plan. Bursting about 3 s past the backlog
is the candidate. It was not tried through a whole session, on hardware, or in
Plex, and it touches ADR 0018. It does nothing for a process that starts at or
after its boundary, so unprepared recoveries stay a known limit, 1.98 s lost,
unless FIX-001 also fixes them.

## The Lag At Each Join

**Cured by FIX-051.** Each join still adds this much, but a later item gives it
back, so it no longer adds up. See [the cure](#the-cure).

Measured on 2026-12-31 for CLOCK-014, before the cure, at commit `4205a240`: three channels at
320x240 through a whole session, each with 70 joins 3 to 4.5 s apart.

| What was joined                                  | Longer at each join, on average | Range per join | Boundary committed late |
| ------------------------------------------------ | ------------------------------- | -------------- | ----------------------- |
| Clips of three frame rates, on a show's canvas   | 33 ms                           | 7 to 98 ms     | 0 to 1 ms               |
| Ordinary whole programs, 23.976 fps              | 37 ms                           | 24 to 107 ms   | 0 to 2 ms               |
| Parts of one show, each starting where one ended | 32 ms                           | 7 to 98 ms     | 0 to 2 ms               |

- **Every join does it, not only a break's.** AAC starts each process with one
  extra 21 ms frame, and fills its last one, 11 ms on average. The next item
  starts after both ([ADR 0021](../adrs/0021-continuous-splice-timestamps.md)).
  That arithmetic gives 33 ms at 23.976 fps, picture included. The 109 ms
  above is only four splices.
- **The schedule does not move.** Boundaries follow the clock and were as
  punctual at the 70th join as at the first, so the 8 s limit on a late
  transition is never nearer. The guide stays right.
- **Only a viewer who stayed tuned moved.** They were sent a little more than they
  could play in the time, so they fell behind, and their buffer grew. Tuning again
  started afresh, and nothing else reliably caught it up.

| Joins an hour          | Behind after a day tuned |
| ---------------------- | ------------------------ |
| 2, whole programs only | 2 s                      |
| 30                     | 24 s                     |
| 60                     | 48 s                     |

Worked out from the code and not run, a player that keeps nothing itself would have
been cut off after about 8 hours at 11 Mbps and 30 joins an hour, once what waited
for it filled the server's 32 MiB queue; one that keeps 16 s, after about 25.

### The Cure

The session knows at each commit how far the output is behind, and asks the next
process it prepares for that much less. A part of a show that goes on after a break
gives up nothing
([ADR 0021](../adrs/0021-continuous-splice-timestamps.md#amendment-2026-12-31-what-joins-add-is-given-back)).
Channels at 320x240 aired side by side, items mostly 3 to 3.5 s long, one run each
in software. The figures are how far behind the schedule a viewer was at a join,
counted from the first:

| What aired                                                         | Joins | Before, at the last join    | Now, at worst | Now, at the last join |
| ------------------------------------------------------------------ | ----- | --------------------------- | ------------- | --------------------- |
| A 23.976 fps show and two clips a break, of 25, 29.97, and 60 fps  | 40    | 1.37 s                      | 0.11 s        | 0.04 s                |
| Whole programs of 23.976, 25, 29.97, and 60 fps                    | 40    | 1.65 s                      | 0.07 s        | 0.02 s                |
| Clips, a program with a black tail, and off-air time, by turns     | 40    | 2.68 s                      | 0.26 s        | 0.26 s                |
| A 10 fps show with one clip a break                                | 40    | Still growing, 1.5 s at 182 | 0.12 s        | None                  |
| Whole programs of 25 and 10 fps by turns, a clip after each        | 40    | Still growing, 3.9 s at 253 | 0.24 s        | 0.16 s                |
| A show and four clips a break, all missing                         | 44    | Not measured                | 0.16 s        | 0.08 s                |
| The same with 3 s clips cut to a quarter, whose last frame is held | 44    | Not measured                | 0.16 s        | 0.06 s                |
| The same with 7 s clips cut to a quarter, so a card follows        | 24    | Not measured                | 0.71 s        | 0.32 s                |
| Programs with 20 ms of black tail                                  | 44    | Not measured                | 0.09 s        | 0.07 s                |

- **Every part of the 23.976 fps show aired whole**, 72 frames of 72, whatever its
  clips did.
- The third channel's
  figure from before the change had its clips in another order.
- **A tone stopped at a join is no louder a tick than it was.** Above 5 kHz it
  peaked at 0.05 of full scale both before and after, in an earlier form of the
  change.
- **Black and off-air time add the most**, up to 0.1 s each, because their
  near-silent sound shares packets. So the third channel swings the most.
- The 10 fps rows' earlier figures are the challenge's, of a form of the cure that
  let them add up.
- A day on air was not run.

A boundary that comes 3 to 5 s late is a separate, older cause. Earlier
checks, not repeated here, found it leaves the viewer 1.1 to 3.2 s behind until
they tune again ([ADR 0018](../adrs/0018-join-backlog.md#amendment-2026-12-29-eight-seconds-to-cross-a-boundary)).

## A Repeated Frame When A Show Returns

Found on 2026-12-31. A show that returns between two frames of its file airs its
next frame twice, for 42 ms, and loses none. FFmpeg does it whenever it keeps a
steady frame rate from such a start, 3 ms before a frame included. The same
happens at a tune. A break at a whole millisecond in 23.976 fps media nearly
always starts between two frames.

## Method

- **Signal**: production's channel stream manager and FFmpeg packager, FFmpeg
  6.1.1-3ubuntu5, software encoding, on an AMD Ryzen 5 1600X. The prepare lead
  was 3 s and the recovery window 2 s, as in the server.
- **Schedule**: a 1920x1080 show at 23.976 fps, tuned 30 s in; 20 s later a
  break; then the show from where it left. Each recording is about two minutes
  long, and each way was recorded twice, as were clips at their own size.
- **Other recordings**: one each, 40 to 75 s long. Very short clips came 15 s
  after the tune; the missing clips and the show segment prepared ahead came 8 s
  after it. The follow-up runs for bad clips tuned 40 s into the show, 10 s
  before the break.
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
  has a jump in its own sound, 10.6 s in. The same jump is in all seven
  recordings that air clip 1 whole.

## Sources

- FFmpeg 6.1 filter manual, `concat`: every segment needs the same picture
  size, and shorter sound is padded with silence. `realtime, arealtime`: they
  slow filtering to match real time approximately.
- [Surround in the browser](surround-browser-check.md) and
  [the native canvas spike](native-canvas-spike.md), for the method and the
  earlier browser results.

## Implications For kraziTV

- CLOCK-002 should choose one process per clip, for the reasons under
  [the answer](#answer). A missing clip is not one of them.
- CLOCK-014 asserts that the show resumes at the frame it left. That holds for
  a prepared segment and fails after a cold tune until FIX-001 merges. The
  cold-tune loss is FIX-001's to fix, not a limit for the ADR to accept.
- CLOCK-002 should name the 1.98 s an unprepared recovery loses as a known
  limit, unless FIX-001 fixes that too.
- CLOCK-014 also asserts no pause longer than a frame. Delivery cannot meet
  that: the pause before a splice reached 3.4 s with every clip readable. The
  test should check the viewer's buffer, or the timestamps, instead.
- CLOCK-014 and the owner's Plex check should also tune in during a break, near
  the start of a clip, where the viewer has almost nothing banked.
- A clip of three seconds or more gives the next process its full lead. Two
  seconds is too short before the show comes back.

## Open Questions

- Plex, which the owner watches at the end of the run.
- Hardware encoders. Only software was measured.
- Several very short clips in a row at a cold tune. Each clip that ends before
  the tune is ready restarts it, which could use up the 12 s startup timeout.
  One restart worked; no failure was reached.
