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
  one that never produces output, or later falls silent, fails the session.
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
  ahead, or picks another item. Its wording is one fixed string the owner
  chose; unlike filler's (ADR 0014) it names no time, because the session
  cannot know when programming resumes in the programming timezone.
- **One stand-in per item, and none for itself.** A stand-in that fails, or
  cannot start, fails the session as any process did before. A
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
  cleanup failures; those keep ADR 0008's behavior of ending subscribers.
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
  session there.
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
gets a card that starts cold, and is not restarted.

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
- **3.5 s lasts until the card.** The file is all sent about three seconds ahead,
  five silent seconds follow, and the card needs about 1.2 s, so it airs about
  3.2 s after the file's end. A longer tail would put the viewer further behind
  the schedule each time.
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
- **The five seconds count from the process's end when that came before its
  boundary**, not from the commit. A clip with a second or so left is all sent
  before its boundary, so its card would otherwise come up to three seconds too
  late. How late the boundary itself is does not count.

Measured as in the amendment above, one run each. The most each run took from
what the viewer had in hand:

| Case                                                         | Before | Now   |
| ------------------------------------------------------------ | ------ | ----- |
| Six good 3 s clips                                           | None   | None  |
| Six 3 s clips cut to half their bytes                        | 5.0 s  | None  |
| Nine 3 s clips: half, good, unreadable, and never opening    | 6.7 s  | 2.5 s |
| Three 10 s clips cut to 5 s                                  | 8.5 s  | None  |
| Three 10 s clips cut to about 1 s                            | 13.6 s | 0.4 s |
| Three 10 s clips with nothing left to read                   | None   | None  |
| An unreadable clip, then a boundary 4 s late                 | 3.5 s  | 3.5 s |
| A 3 s clip cut to half its bytes, then a boundary 7.5 s late | 4.1 s  | 2.6 s |

- What the nine clips still take comes from the two that never open.
- **A viewer now ends up to about 0.3 s further behind the schedule for each 3 s
  clip cut off, and about 0.7 s for each 10 s one.** Part of that is the gap that
  follows any near-silent ending
  ([ADR 0021](0021-continuous-splice-timestamps.md)); the longer ones also have a
  card. That time is in hand, not lost.
- **A session's first program tuned at its start reads only 1.5 s ahead**, so if
  more than 3.5 s of it is missing, it can still cost about a second and a half
  before its card. This is worked out, not measured.
- A cut learned just after the tail was sent airs that much of the held frame
  before what follows.
