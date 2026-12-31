# 0023 A Hardware Item That Cannot Start Is Retried Once In Software

## Status

Accepted on 2026-12-23. Amends
[ADR 0020](0020-failed-item-stand-in.md), under which a signal session never
retries an item whose FFmpeg process failed.

Amended on 2026-12-30: an item already on the air is started again when its
process crashed, on the encoder it had. A software retry that crashes before its
item airs is started over once, in software. Neither restart is a software retry or
counts against the graphics chip. See
[ADR 0020](0020-failed-item-stand-in.md#amendment-2026-12-30-a-process-that-keeps-crashing).

Amended on 2026-12-31: a first item's retry goes on where the failed process's
output ended, instead of at the same media offset, when that output holds a
picture. It is then already the viewer's, who saw it twice before. A viewer cannot
start on sound alone, so after a process that made no picture, as a failing chip
may leave, the retry still starts at the same offset.

A hardware process that ends itself in an orderly way sends its sound about 0.4 s
further than its picture, and one that is killed keeps them within 0.02 s. The
retry goes on from the end of the longer, so the first kind loses that 0.4 s of
picture and none of its sound. Going on from the end of the picture would leave the
same pause in it, and also repeat that sound and put the viewer 0.4 s behind the
schedule until they tune again.

## Context

[Broadcast profiles spec 0004](../specs/features/005-broadcast-profiles/specs/0004-hardware-encoding.md)
lets programs encode on a graphics chip. That adds failures that have nothing
to do with the media: a render node the process may no longer open, a driver
that rejects a frame size, or a consumer NVIDIA card at its limit on
simultaneous encodes. FFmpeg exits before it writes anything usable, though
libx264 would have encoded the same file.

ADR 0020 airs the **Programming offline** card for any failed item. That is
right when the media is bad, since a second attempt would fail the same way.
Here it would replace a playable program with a card for its whole airtime.

The session cannot tell the two causes apart. FFmpeg's messages differ by
driver and version, so reading them would be guesswork.

## Decision

- **A hardware process that fails before it airs is replaced once by a
  software process for the same item.** This covers a prepared process that
  fails before its commit, and a session's first process that fails before
  the session is ready. The failure may be an exit with an error, an exit
  before usable output, or a missed readiness timeout.
- **The retry takes the failed process's place and changes nothing else.** It
  starts at the same media offset. (Since amended: a first item's goes on from what
  was already sent, if a viewer can start on that.) A prepared item's retry holds its output
  under the same preparation, so there is still at most one prepared item
  ([ADR 0016](0016-prepared-ffmpeg-process.md)); a commit that arrives before
  the retry is ready goes ahead and waits for its output, as any early commit
  does. A first item's retry keeps the session unready until it produces
  usable output.
- **One retry per item, from hardware to software only.** When the retry
  fails, ADR 0020 applies as written. (Since amended: one that crashed is
  started over once first.) A software process, a stand-in, and
  filler are never retried, and neither is a program whose media check found
  the file missing.
- **A discarded preparation or a stopping session never starts a retry**, and
  discarding or stopping during one stops the retry's process too.

What ADR 0020 decided and this keeps:

- **The session never picks another item.** The retry is the same item at the
  same offset with another encoder, which is packaging. (Since amended: or, for a
  first item, from what was already sent.) What airs, and when,
  stays with kraziBrain.
- **A failure after the commit, or after the first item's readiness, still
  airs a stand-in** until the next commit, on hardware as in software.
  Restarting an item already on air would need a new media offset and a
  second splice inside the program, which is not worth its complexity. (Since
  amended: a crash is worth it, and so is an end
  over a station logo that is gone
  ([ADR 0020](0020-failed-item-stand-in.md#amendment-2026-12-30-a-process-that-crashes)).)
- **A stand-in that fails still fails the session.** Stand-ins always encode
  in software, so the card that covers a failure never depends on the
  graphics chip.

## Consequences

- An item the graphics chip cannot start airs in software instead of as a
  card. A corrupt or missing file still airs the card, after one more failed
  attempt when hardware was tried first.
- A first item retried this way starts late by the failed attempt. The next
  commit still lands on time. Since 2026-12-27 the retry reads ahead by that
  time, so the commit no longer cuts its last moments
  ([ADR 0018](0018-join-backlog.md#amendment-2026-12-27-reading-ahead-by-the-startup)).
- A session's first process otherwise has no readiness timeout of its own,
  only the worker's startup timeout, which fails the tune. A first hardware
  process that hangs can be retried only if the session times it out early
  enough for the retry to become ready within that startup timeout, whatever
  the process wrote before it hung.
- [ADR 0018](0018-join-backlog.md)'s hold on the first viewer's tune ends
  before that timeout on hardware, so a slow burst that works airs with the
  backlog it has instead of counting as a failure.
- A prepared process that hangs is usually still inside its readiness timeout
  when its commit arrives, because the timeout is longer than the prepare
  lead. Its silence then airs a stand-in after the commit, about two seconds
  past the boundary since 2026-12-30
  ([ADR 0020](0020-failed-item-stand-in.md#amendment-2026-12-30-a-card-before-the-viewer-runs-out)).
- A retry that becomes ready and has written a picture shows the file was fine,
  which is evidence against the encoder that needs no reading of FFmpeg's
  messages. Sound alone shows nothing: a file cut off before the item's part of
  it still sends silence before it fails (2026-12-30). A restart after a crash
  on the air says nothing against the encoder either, whichever encoder it runs
  on: the item had aired, and a processor fault crashes both. Spec 0004's
  **Fallback** section owns how many such retries turn hardware off.
