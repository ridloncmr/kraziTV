# 0020 A Failed Item Airs A Stand-In Instead Of Ending The Broadcast

## Status

Accepted on 2026-10-28. Amends
[ADR 0016](0016-prepared-ffmpeg-process.md), whose prepared process that
failed before its commit failed the session at that commit, and
[ADR 0008](0008-shared-active-channel-stream-workers.md), under which any
FFmpeg failure ended the worker and every viewer's stream.

Amended on 2026-12-23: where this ADR says a session never retries, one case
is excepted. A hardware process that fails before its commit, or before the
session's first readiness, is replaced once by a software process for the same
item, and a stand-in airs only if that one fails too. A failure after the
commit still airs a stand-in at once. See
[ADR 0023](0023-software-retry-for-hardware-items.md).

Amended on 2026-12-29: where this ADR says a process that ends at its boundary
is never replaced, one case is excepted. A transition may now commit up to 8 s
after its boundary, and while it waits the finished process falls silent and
the stand-in airs, logged as `output_stalled` though the file is fine. This is
intended: the card keeps the picture from freezing. See
[ADR 0018](0018-join-backlog.md#amendment-2026-12-29-eight-seconds-to-cross-a-boundary).

Amended on 2026-12-30: a prepared process that fails before its boundary gets
its stand-in at once, held for the commit, instead of at the commit. An item
that has written nothing when its commit comes is now watched for silence too,
counted from the broadcast's last output. See
[the amendment](#amendment-2026-12-30-a-card-before-the-viewer-runs-out).

Amended again on 2026-12-30: a file that ends before its cataloged length keeps
its last frame, in silence, for up to 3.5 s of the airtime it leaves. See
[that amendment](#amendment-2026-12-30-a-file-that-ends-early).

Amended a third time on 2026-12-30: an item whose process crashed on the air is
started again once behind its card. A held card that fails, and a process that
cannot be stopped at a boundary, no longer end the session. See
[that amendment](#amendment-2026-12-30-a-process-that-crashes).

Amended a fourth time on 2026-12-30: a crashed item is started again as often as
it crashes, unless it keeps crashing at one spot, and once while it is still held.
A card that crashes is followed by another, and a card with no restart behind it
waits until what its item sent runs out. See
[that amendment](#amendment-2026-12-30-a-process-that-keeps-crashing).

## Context

A signal session serves one channel from successive FFmpeg processes, one
per playout item. Until now any of them failing ended the session: the
first process before readiness failed the tune, a prepared one failed its
commit at the boundary, and a committed one failing mid-program failed the
session at once. The worker then failed, the manager closed every
subscriber, and nothing restarted the channel; Plex showed an error until a
viewer tuned again, which failed again while the same item aired.

The commonest cause is a media file that went away after its catalog scan:
deleted, renamed, or on a mount that dropped. FFmpeg exits within a second
saying so. Corrupt media that FFmpeg cannot decode past some point fails the
same way mid-program.

## Decision

- **A failed item airs a stand-in.** When an item's FFmpeg process fails, or
  stays silent past its readiness timeout, the session starts a stand-in in
  its place: filler's card reading **Programming offline** over silence,
  so the splice keeps one stream layout. This covers the
  first process, a prepared one at its commit, and a committed one mid-item.
  The session's completion does not settle, so the worker, its subscribers,
  and its transition loop carry on.
- **An airing item that falls silent has failed too.** Once an airing
  process has produced usable output, five seconds without another chunk
  bring in its stand-in. That catches FFmpeg hung on a stalled read, and
  media shorter than its probe said, whose FFmpeg finishes cleanly before
  the boundary, both of which once left the output idle until then. A
  healthy process writes several chunks a second, and five seconds is
  shorter than the roughly ten seconds a viewer holds from the join backlog
  (ADR 0018), so the card arrives before the picture freezes. The watch
  moves with every commit, so a process that ends at its boundary is never
  replaced. A stand-in started while airing gets the readiness timeout, so
  one that never produces output, or later hangs, fails the session. (Since
  amended: one that finished is followed by another.)
- **A stalled item that recovers returns.** A silent process that is still
  running is set aside behind its stand-in rather than stopped, and its
  output is dropped until a clean entry point: a PAT, then a video
  keyframe. There the stand-in stops and the item cuts back in. FFmpeg
  paces itself afresh after a pause rather than bursting through what it
  missed, so the item resumes where it froze and runs late by the stall;
  the next commit still lands on time and cuts its last seconds. An item
  that never writes again is stopped at that commit, and one whose process
  has exited, as with short media, cannot return.
- **The stand-in lasts until the worker's next commit**, or until its stalled
  item returns. It is started for
  the failed item's whole airtime, an upper bound the next commit truncates,
  as it truncates every item. The worker's boundaries are unchanged: the
  next playout item airs at its scheduled start.
- **The session never decides what airs instead.** A stand-in is packaging
  continuity, like a black tail, not programming: it never retries, skips
  ahead, or picks another item. (Since amended: a crashed item is started
  again.) Its wording is one fixed string the owner
  chose; unlike filler's (ADR 0014) it names no time, because the session
  cannot know when programming resumes in the programming timezone.
- **One stand-in per item, and none for itself.** A stand-in that fails, or
  cannot start, fails the session as any process did before. (Since amended: only
  one on the air does, and not on its first crash.) A
  preparation that cannot start at all still rejects `prepare()`, and held
  output past its limit still fails the session.
- **A prepared program's media is checked before FFmpeg starts.** When the
  file is absent or unreadable, the preparation starts the stand-in
  instead and holds it like any prepared process, so the boundary into it
  is seamless. The check is asynchronous, so a stalled network mount never
  blocks the event loop, and one unanswered within 2 seconds lets FFmpeg
  start and find out itself. The first process of a session is not
  checked: the viewer's tune waits on it, and FFmpeg reports a missing file
  within a second, after which its stand-in airs.

## Consequences

- One bad or missing file no longer ends a channel's broadcast signal;
  viewers see **Programming offline** and hear silence until the next item.
- A tune during a failed item succeeds onto the stand-in instead of failing.
- Logs report `signal_item_replaced_by_stand_in` as a warning with the
  item's identity and the failure's code and reason, after FFmpeg's own
  error line, and `signal_media_missing` when the check found the file gone.
- A worker still fails on transition failures, a failed stand-in, and
  cleanup failures; those keep ADR 0008's behavior of ending subscribers. (Since
  amended: a held stand-in, and a process a boundary replaced, are excepted.)
- A hung or short item costs viewers up to five seconds of frozen picture
  before the card, logged as `signal_item_replaced_by_stand_in` with reason
  `output_stalled`. A hang that clears brings the item back, logged as
  `signal_item_resumed`, minus its last seconds at the boundary.
- `npm run test:ffmpeg` covers a missing file mid-schedule and at tune-in;
  an FFmpeg process killed with SIGKILL mid-program, while held before its
  boundary, and just after its commit; one frozen with SIGSTOP that never
  resumes and one that does; and a file shorter than its airtime.

## Amendment 2026-12-30: A Card Before The Viewer Runs Out

A viewer plays down what they hold for as long as nothing is sent, and never
gets that time back. Two cases sent nothing for longer than they had to
([measured in ADR 0016](0016-prepared-ffmpeg-process.md#amendment-2026-12-30-the-pause-before-a-boundary)),
and breaks, which put short clips back to back, can repeat them.

- **A failed preparation starts its stand-in at once.** A corrupt file fails
  about two seconds or more before its boundary, and a card needs about 1.2 s to
  start. The card takes the failed process's place under the same preparation,
  held like one for a missing file, so there is still at most one preparation.
  A hardware process gets its software retry first
  ([ADR 0023](0023-software-retry-for-hardware-items.md)), and the card starts
  when that fails too. A card that could not be started is tried once more at
  the commit. One that starts and then fails before the commit still fails the
  session there. (Since amended: another is started at the commit.)
- **An item slow to open is watched from the last output, not from its first.**
  The five silent seconds now also run for a prepared item that has written
  nothing usable by its commit, and they count from the broadcast's last output
  before that commit.
  Delivery already pauses for about three seconds before a boundary, so the card
  starts about two seconds after it. An item that is only a second or so late
  airs with no card. After a card there is no such wait: a next item that is not
  open yet gets its own card at its commit, or a break of 3 s clips on a mount
  that went away would end every clip before its card started. A stand-in and a
  session's first process keep their own limits: they start cold, and there is
  nothing better to replace them with.
- **A card that finishes before its boundary is followed by another.** A card
  runs for its item's airtime, but a held one starts up to a lead before the item
  and so ends that much before the boundary. A boundary may itself be 8 s late
  ([ADR 0018](0018-join-backlog.md#amendment-2026-12-29-eight-seconds-to-cross-a-boundary)),
  and a silent card used to end the session after five seconds, as a missing
  file's already did. Now a card whose process ended cleanly is replaced after
  those five seconds, with the same reason shown. A longer card was not chosen,
  because each one would put every viewer up to three seconds further behind the
  schedule. A card that hangs or fails still ends the session.
- **A set-aside item that cannot be stopped no longer ends the broadcast.** A
  read on a dead drive can outlast even a kill. The next commit asks the process
  to stop and airs the next item either way; stopping the session tries again,
  and still reports a process it could not end.
- **An item that opens late still airs from its beginning.** Its process is set
  aside behind the card like a stalled one, with no limit but its own airtime,
  and cuts in at its first keyframe. It runs late by that much, so the next
  commit cuts its end. The card gives its reason as `item_readiness_timeout`.

Measured through a signal session, alone on the reference machine, at 1080p with
x264, the lowest of two or three runs of each. The viewer tuned 2.5 s before the
break or the file, and had 7.6 s in hand at a boundary that is met:

| Case                                   | Least in hand before | Now   |
| -------------------------------------- | -------------------- | ----- |
| Six 3 s clips FFmpeg could not read    | 3.4 s                | 7.6 s |
| A file that took 6 s to open           | 2.6 s                | 3.8 s |
| A file that never opened               | Not measured         | 3.8 s |
| The same, after a run of 3.1 s clips   | Not measured         | 1.0 s |
| Four 3 s clips whose file never opened | Not measured         | 1.4 s |

- An unreadable clip's card was ready 0.7 s after it started, more than two
  seconds before its boundary.
- Through clips that never open, delivery still pauses for 1.2 s at each clip
  after the first, because every such card starts cold at its commit. That
  viewer's lows were 3.1, 2.1, 1.4, and 1.4 s. One with less in hand sees the
  picture freeze.
- A clip that dies less than a second or so before its boundary still costs the
  rest of its card's start.

What stays as it was: an item that fails or falls silent once it is on the air
gets a card that starts cold, and is not restarted. (Since amended: one that
crashes is.)

## Amendment 2026-12-30: A File That Ends Early

A half-copied file opens, sends what it has, and finishes cleanly. Nothing filled
the rest of its airtime. A black tail is planned from the cataloged length, which
such a file still claims, so FFmpeg was never told to add one, and the card waits
for five silent seconds, longer than a short clip lasts. Each such clip cost the
viewer what it was short of, for good.

- **Every program without a black tail repeats its last frame, in silence, for up
  to 3.5 s after its file ends, and never past its airtime.** A file as long as
  its airtime adds nothing: the output was the same size, byte for byte, on
  FFmpeg 6.1, 7.1, and 8.0. FFmpeg writes the tail at once, so it still finishes
  about three seconds before the boundary.
- **The card starts about a second before what was sent runs out**, so a longer
  item still ends at its boundary. The session measures what the item sent on the
  output's own timeline, and a card takes 0.5 to 1.2 s to its first output. The
  five silent seconds above put the card a fixed time after the file's end
  instead, and a small picture's card starts sooner, so each such clip put the
  viewer up to 1.5 s further behind the schedule.
- **What an item runs over counts against the next one**, up to half a second
  (since amended: up to a second, what a card that starts at once runs over), so
  a break of cut-off files does not put the viewer further behind with each. It is
  bounded because a viewer who tuned in since never got that time.
- **After a card that covered a late boundary, an item counts from its commit**,
  not from when it was due. The card kept the viewer supplied until then, so
  counting from the due time started the next card too early: two such clips with
  boundaries 4 s late left the viewer 4.2 s behind. Nor does a card for a late
  boundary start before what the item sent is about to run out.
- **An item that filled its airtime gets a card only when its boundary is late**,
  about 1.5 s or more. Its silence counts from no sooner than 3.5 s before the
  boundary, when a whole file is all sent, though a cut-off one may have sent
  everything well before. A next item slow to open gets its card by the same
  count.
- **It is the last frame and not black.** FFmpeg's filter makes black even from a
  file with no frame at all, which then aired in place of the card held for it.
  It also keeps a file a few frames short from flashing black.
- **An item with sound but no picture to send fails.** Its file is cut off before
  the part this item airs, as a later segment of a show can be. The sound would
  only be the silence added here. It gets its card before the boundary, as a file
  that sends nothing always has. So does a file with no sound of its own, which
  until now sent silence without a picture. A program whose picture ends well
  before its sound fails the same way when a segment starts after the picture's
  end, but only once that segment is all sent, so a card may show for its last
  second or two.
- **Sound or picture made for a file that lacks it ends with the file's tail.** It
  used to run to the end of the airtime at once, so the card came after all of it:
  a 20 s clip with no sound, cut to 1.5 s, left a 15 s hole in the picture.
- **What is logged.** While boundaries are on time, a cut-off file is logged only
  when a card fills what it is missing, as `signal_item_replaced_by_stand_in`.
  That takes more than about 3.6 s missing. Below that FFmpeg reports success,
  and the held frame is the only sign.

Measured through a signal session as in the amendment above, with x264. The most
each run took from what the viewer had in hand, and how much further behind the
schedule the viewer was at its end. One run each; a range is two:

| Case, 1080p unless noted                                     | Taken before | Taken now     | Behind now   |
| ------------------------------------------------------------ | ------------ | ------------- | ------------ |
| Six good 3 s clips                                           | None         | None          | 0.1 s        |
| Six 3 s clips cut to half their bytes                        | 5.0 s        | None          | 0.1 s        |
| Nine 3 s clips: half, good, unreadable, and never opening    | 6.7 s        | 3.5 s         | None         |
| Three 10 s clips cut to 5 s                                  | 8.5 s        | 0.3 s         | None         |
| Three 10 s clips cut to about 1 s                            | 13.6 s       | 0.3 s         | 0.2 s        |
| Twelve 10 s clips cut to 5 s, 640x360                        | 25.0 s       | None to 0.7 s | 0.3 to 0.6 s |
| Twenty-four 3 s clips cut to half, 640x360                   | 23.3 s       | None          | 0.8 s        |
| An unreadable clip, then a boundary 4 s late                 | 3.5 s        | 3.5 to 3.7 s  | None         |
| A 3 s clip cut to half its bytes, then a boundary 7.5 s late | 5.3 s        | 4.4 s         | None         |

- What the nine clips still take comes from the two that never open.
- **Being behind the schedule added up, and nothing caught it up** until the
  viewer tuned again, because a splice only moves later items forward. (Since
  amended: later items
  [give it back](0021-continuous-splice-timestamps.md#amendment-2026-12-31-what-joins-add-is-given-back),
  up to a second.) What was left was about
  0.03 s for each clip, cut off or good, and up to about half a second once after
  a run of cut-off clips: a small picture's card starts sooner than the second
  allowed for it, and only the next cut-off item takes that back.
- **A file missing between 3.5 and about 3.7 s gets no card**, and costs the
  viewer up to 0.15 s each time. What the items before it ran over counts as sent,
  up to half a second, so after a long run of splices the range reaches about
  4.2 s and the cost about 0.65 s. Most of that takes back time the viewer had
  gained. (Since amended: joins no longer add up, so it takes something like a
  run of cut-off files or an interrupted program to run over that far.)
- **A session's first item is not measured**, because it starts with a backlog.
  Its card still waits for five silent seconds, and it can cost up to about a
  second and a half, or leave the viewer about a second behind, once.
- A cut learned just after the tail was sent airs that much of the held frame
  before what follows.

## Amendment 2026-12-30: A Process That Crashes

On some processors FFmpeg crashes now and then on a file it otherwise plays
([Crashes on first-generation Ryzen](../knowledge_base/first-generation-ryzen-crashes.md)),
and the viewer then watched the card for the rest of the program. An item that
fails on its media would only fail again, which is why nothing was restarted. A
crash is different.

- **An item whose process dies on the air from SIGSEGV, SIGILL, or SIGBUS is
  started again, once.** (Since amended: as often as it crashes, unless it keeps
  crashing at one spot.) The card starts first, as for any failure. The new
  process runs behind it like a stalled item that may recover, and cuts in at its
  first keyframe. Should it crash too, or fail, the card stays until the next
  commit. An exit with an error, SIGKILL, and SIGABRT, with which FFmpeg ends
  itself on media it cannot handle, never restart anything. (Since amended on
  2026-12-31: an item whose station logo is gone is the one exception. FFmpeg opens
  the logo again when a file changes size partway and ends if it cannot, so the
  item is started again without its bug, once: the restart draws no logo, so an
  ordinary failure after it brings the card.)
- **It continues where the broadcast has got to**, so nothing airs twice. What a
  card already covered counts, as when a crash comes to light only after the
  item fell silent. The new process reads ahead by its own start, as one started
  late always does ([ADR 0018](0018-join-backlog.md)).
- **It needs at least 3 s of its media left.** With less, it would flash up after
  the card for a moment.
- **It keeps the item's packaging plan, its encoder included.** ADR 0023 says
  what that means for the graphics chip.
- **kraziTV's FFmpeg for channels leaves no core file on Linux.** A crashed
  process has not exited until its core is written, which took 32 s here, and
  nothing can be restarted before. Each is started through `prlimit`, from the
  same package as `ionice`, with a core limit of one byte. A limit of none does
  not do it: Linux ignores that when it hands cores to a program such as
  systemd's, and only one byte tells it to skip the core. In the image, as its
  own user, a crashed 1080p FFmpeg then exited in 0.01 s instead of 1.1 s. Where `prlimit` is missing the
  server logs `ffmpeg_core_files_not_skipped` and plays on: the card then comes
  after five silent seconds, and the restart once the core is written. It logs
  the same under a hard core limit of 0 (Docker `--ulimit core=0`, systemd
  `LimitCORE=0`), which `prlimit` cannot raise. That is harmless where cores go to
  a file, since none is written then anyway.
- **A missing FFmpeg now reads as one that failed, not one that did not start**, on
  Linux: `prlimit` starts and exits with 127. The code is `packaging_failed`
  instead of `packaging_start_failed`, with `prlimit`'s reason in the log. The
  HTTP answer and the screen's words are the same for both.
- **A held card that fails before its boundary is replaced at the commit**, by one
  that starts cold. Only a card that fails or hangs on the air still ends the
  session. (Since amended: one that crashes there is followed by another.)
- **A process that cannot be stopped never ends the broadcast.** The amendment
  above covered an item already behind its card. The same now holds for whatever
  is on the air when a boundary replaces it: the next item is already airing, and
  ending it would not free the stuck process. FFmpeg's failure is logged as
  before, and stopping the session tries again and still reports it. Not covered
  is a held process that a cut discards: a session holds one preparation at a
  time, so the next item cannot start until that one has stopped.

Measured through the channel manager, alone on the reference machine, with x264.
A viewer tuned 6 s into a 24 s program, whose process got SIGSEGV 6 s later:

| Picture | Runs | In hand before | Least after | Card shown | Program aired |
| ------- | ---- | -------------- | ----------- | ---------- | ------------- |
| 1080p   | 2    | 9.4 s          | 8.7 s       | None       | 24.0 s        |
| 640x360 | 2    | 8.8 s          | 8.8 s       | None       | 24.0 s        |

- The program was back before the card had sent anything, nothing was
  repeated, and the next program began on time. Before, the card aired for the
  12 s that were left. A crash does lose a moment of picture and sound, which the
  amendment below measures.
- On a busy machine the card can win. It then airs until the program is back, and
  the viewer is behind the schedule by about as much until they tune again. Beside
  24 busy loops it aired for 0.3 to 1.2 s, and the viewer kept 4.8 s or more.
- On VAAPI a crashed item was back in 0.2 to 0.45 s, still on the chip, with no
  card.

## Amendment 2026-12-30: A Process That Keeps Crashing

One restart was too few. On the reference machine FFmpeg crashed about once in
four minutes under load, so a long program would crash again and then air the card
to its end. A crash before an item aired cost the whole program.

- **An item is restarted after every crash, as long as each process airs ten
  seconds.** Of processes that do not, two in a row are allowed; after a third
  crash the card stays until the next commit. What a process aired before and
  after it fell silent counts together. So a film survives any number of crashes
  spaced ten seconds of airtime or more apart, and loses its rest to three that
  follow each other sooner, wherever in it they are: three within 9.2 s cost one
  the last 114 s of its airtime. A file that always crashes at
  one spot is stopped, however far into it the spot is: a restart begins where the
  crashed process's output ended, so one that crashes at the same spot airs next to
  nothing. Such a file costs the viewer two short returns at most before the card.
  The exception is a card that covers the spot itself, after which the program goes
  on past it.
- **Why two and not one.** At one crash in four minutes, about 4% of restarts
  crash again within ten seconds. With one allowed, a film that crashes five times
  would lose its rest in about one case of five; with two, in fewer than one of a
  hundred. A plain limit per item would have to be guessed for each length, and a
  limit by the clock would not tell a file that is slow to open from one that
  plays.
- **Each restart continues where the broadcast has got to**, cards included, so
  it takes back the time a card before it took, by skipping that much. Being late
  does not add up over a program's crashes.
- **An item that crashes before it airs is started over, once.** A held item starts
  from its beginning, since nothing of it was sent. A session's first item has sent
  part of its backlog when it crashes, and the viewer whose tune is waiting gets
  that. So it goes on where that ended, and the tune is answered once the rest of
  the backlog is sent. Sound sent before any picture does not count, because a
  viewer starts on a picture and never gets it: such an item starts from its
  beginning, backlog included. Started from the beginning, it aired up to 8.6 s twice and
  left the viewer that much behind. On hardware the software retry of
  [ADR 0023](0023-software-retry-for-hardware-items.md) still comes first, and the
  restart follows only if that crashes. It is once because a lead is about three
  seconds, and a second try would take the time its card needs. It is tried
  however little time is left: an item not open at its commit airs as soon as it
  is, and the watch for silence covers one that is slower. A card would take about
  as long to start and then replace the whole program.
- **A card that crashes on the air is followed by another**, under the same limit,
  and a restart on its way still takes over from that one. A third card in a row
  that crashes within ten seconds ends the session, even with a restart on its way.
  So does, at once, a card that fails in any other way or hangs.
- **A card with no restart behind it starts about a second before what its item
  sent runs out**, as the one for a cut-off file does, instead of at once. It goes
  for every failure on the air, not only a crash. Until then the program is still
  on the viewer's screen, and is described as airing. A session's first item is
  not measured, so its card still starts at once.

Measured through the channel manager as above, on 2026-12-31, at 640x360
unless noted. Two to four runs each. No card aired in any but the case that says so:

| Case                                                      | Result                                                                                                   |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| A 24 s program, crashed once                              | Aired to 23.9 s. At most 3 frames and 0.16 s of sound lost at one place                                  |
| A 40 s program, crashed at 10, 14 and 28 s                | Aired to 39.8 s or later. At most 3 frames and 0.17 s of sound lost at one place; the next began on time |
| A held program, crashed 2 s before its boundary           | On time, from its first frame                                                                            |
| A held program, crashed 0.2 s before its boundary         | 0.10 to 0.14 s late, from its first frame                                                                |
| A program crashed about a second after each time it began | Two restarts, then the card; the next began on time                                                      |
| A program crashed while its tune waited                   | 19.9 to 20.0 s aired of 20, each moment once, where it was 27.2 s before. Tune answered in 0.9 to 1.0 s  |
| The same at 1080p                                         | 20.0 s aired of 20, each moment once, where it was 22.4 s before. Tune answered in 2.5 to 2.9 s          |

- **A crash always costs a moment.** What the process had not finished sending is
  gone, and the restart begins where the longer of picture and sound had got to,
  so the other has a hole. A second measurement the same day, of the version
  before this one, found 0.09 to 0.39 s of sound and 1 to 6 frames lost.
- At 1080p, a held program that crashed 0.2 s before its boundary aired 0.6 s late,
  without a card.

Not covered:

- **A file that always crashes as it opens** gets its card up to about a second
  later than before when it is held, since it is tried twice first.
- **A session's first item whose crash ends in a card** still leaves the viewer
  1.3 to 2.2 s behind the schedule until they tune again, and so does a card that
  crashes.
- **A held process that a cut discards and that cannot be killed** keeps the next
  item from starting, because a session holds one preparation at a time.
- **A restart can skip up to 0.5 s** (since amended: 1 s) when items before it ran over, which brings
  the viewer back toward the schedule.
- **Break scans' FFmpeg** can still write core files.
