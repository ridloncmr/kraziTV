# 0025 A Schedule Entry Owns Its Breaks

## Status

Accepted on 2026-12-28, under the owner's delegation of 2026-12-27. The owner
reads it, and watches a channel with breaks on Plex, once the breaks and
branding feature is built. A Plex failure there reopens the choice of
[one FFmpeg process per clip](#transmission).

Amended on 2026-12-29: an entry's first item and off-air time no longer keep
the strict revision check either; only a promo does. See the 2026-12-29
amendment of [ADR 0008](0008-shared-active-channel-stream-workers.md).

Amended on 2026-12-30: a clip whose own loudness is not measured is never
raised, but in a break inside a show measured quieter than typical it is lowered
by the difference, as if it were typical, since it may be louder than anyone
knows. Everywhere else, the break after a show included, it keeps its own volume.
A raise takes no peak above −6 dB, and leaves a peak already above that as it
was. Two costs are accepted. When a quiet clip with high peaks is raised a lot,
the balance between its speakers can flatten for a moment. And the first 0.1 s or
so of a raised clip gets less of the raise. The review worked these two out in a
model of the filter, not in FFmpeg.

Amended on 2026-12-31: joins no longer put a viewer further and further behind.
Each adds about 33 ms, and a later clip gives it back from its end. See
[Consequences](#consequences).

Amends [ADR 0003](0003-materialized-schedule-entries.md)'s entry end and
transition revalidation,
[ADR 0008](0008-shared-active-channel-stream-workers.md)'s rule that a new schedule
revision invalidates the prepared item,
[ADR 0015](0015-scheduled-interruption.md)'s cuts,
[ADR 0016](0016-prepared-ffmpeg-process.md)'s prepare lead, and
[ADR 0024](0024-planned-off-air-coverage.md)'s playout cursor, regeneration boundary,
and revision check.

## Context

[Breaks and branding spec 0004](../specs/features/006-breaks-and-branding/specs/0004-breaks-and-the-clock.md)
puts breaks filled with clips inside shows and between them. Until now one
schedule entry was one program playout item, and an entry ended when its media
did. The guide, cuts, the playout cursor, and the regeneration boundary all
rest on that.

A break also puts a splice every few seconds to a minute, often between a
widescreen HD show and 4:3 SD ads.
[The splice spike](../knowledge_base/break-splice-spike.md) compared one FFmpeg
process per clip with one for a whole break. Every measurement below is from it.

## Decision

### The Entry

- **Breaks are persisted with the entry that owns them**, clips included, in
  the transaction that writes the entry. Deriving them on demand would let an
  edited bucket rewrite an airing show. The break after a program belongs to
  that program.
- **An entry's end includes its breaks.** `ends_at` is when the next program or
  off-air time starts; `duration_ms` stays the media's length. The guide and
  XMLTV list the entry from its start to that end, so they show no clip and no
  gap.
- **Regeneration never changes an airing entry's breaks.** Every clip keeps its
  place and length until the entry ends, even if its bucket changes or its media
  is removed or goes missing; the stand-in
  ([ADR 0020](0020-failed-item-stand-in.md)) airs where it cannot play. A stored
  clip holds its media item against purge, as an entry does. Only what a held
  promo advertises may be filled in or replaced later
  ([spec 0007](../specs/features/006-breaks-and-branding/specs/0007-generated-promos.md)),
  and that moves nothing.
- **An entry with breaks keeps every item, whatever happens to its show.** If
  the show is marked missing, fails a later probe, or is found shorter, its
  segments keep their places and lengths, worked out from the entry's
  `duration_ms` and never from the media's length today. A segment whose file
  can still be read plays; the stand-in airs over one that cannot, and the clips
  air as planned. An entry with one item survives this because its FFmpeg
  process already holds the file open. One with breaks opens the show again
  after each break, so dropping its items would end the broadcast for everyone
  watching. An entry with no breaks is unchanged: it yields no item to a new
  tune while its show is not playable.

### The Playout Timeline

- **One entry expands into several playout items**, in order and with no gap:
  program segments, each starting in the media where the last one stopped, and
  clips. An entry with no breaks is one item, as before. Items are still
  derived, never persisted.
- **The program cursor gains a position**:
  `{ kind: "program", scheduleEntryId, position }`. The position is the item's
  index in the entry's expansion, from 0. The cursor is stale when its entry is
  gone or has no item at that position. The off-air cursor is unchanged.
- **Joining works through the entry.** Channel state finds the item airing
  inside the entry and the offset into that item's media. A viewer who tunes in
  during a break joins the clip; one who tunes in after it joins the show past
  it.
- **The regeneration boundary is the end of the airing entry**, breaks
  included, or of the airing off-air interval. An airing show keeps its
  remaining breaks.
- **A cut applies to the entry as a whole.** The item it falls in ends there,
  and the items after it are dropped. An interrupting reservation may start
  anywhere before the entry's end, in a clip or in the show.
- **A cut written into an entry with breaks sets the entry's end only.**
  ADR 0015 writes a cut when its reservation is deleted after the cut aired.
  The media length stays, because the segments are worked out from it, and the
  break and clip rows that start at or after the cut are deleted. So a cut entry
  can end before its media would have, and no database check may forbid that. An
  entry with no breaks is written as before.
- **A transition revalidates the entry and the position.** A new schedule
  revision alone no longer makes a later item of the airing entry stale. It
  still commits when both of these hold, read after the write lock is held:

  - its position still names an item with the same content, start, and end,
    where content is the media item and the offset the item starts at in it; and
  - that item covers the instant of the commit, so one that ended during a long
    wait for the lock never airs.

  Otherwise saving any change during a break would throw away a good preparation
  and pay for an unprepared start. The strict revision check stays for a promo,
  whose words depend on later entries.

### Transmission

- **Each clip is its own FFmpeg process**, as every playout item is. Both ways
  played without a freeze or a resync in Chromium and Firefox, and cost the same
  processor time. One process per clip won because:

  | Question                                              | One process per clip                                                             | One process per break                                             |
  | ----------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
  | What one unreadable 15 s clip costs a 45 s break      | Its own 15 s                                                                     | All 45 s                                                          |
  | What a viewer who tunes in 1 s into a clip has banked | 1.0 to 1.1 s as each splice's media arrives                                      | 0.2 s, and never a backlog, however far in                        |
  | What must be built                                    | Nothing: media check, stand-in, software retry, and joining all work on one item | New handling for missing files, clip lengths, and joining partway |

  One process per break has fewer splices, and its timeline holds when a clip's
  file is cut off. Neither outweighs the rows above.

- **Clips air on the canvas of the show their break belongs to**, at its frame
  rate, scaled to fit with bars. The break after a show is included, so the
  picture changes size only when the next show starts. This is an exception to
  native canvas. With clips at their own size, Chromium had to seek past a hole
  at 3 of 10 splices; on the show's canvas there were none.
- **A clip's volume is matched** with one fixed gain: to its show during a
  mid-show break, and to a typical loudness between shows or when a measurement
  is missing.
- **SignalPackager never learns why an item was chosen.** It receives a file, an
  offset, a length, the facts that decide the canvas, and the loudness.
- **Every clip, and every segment of a program with a break inside it, lasts at
  least the prepare lead, 3 s**, unless a cut shortens it. A program with no
  break inside it may still be shorter, as today. The next process cannot start
  before the item ahead of it does, and took up to 1.99 s to be ready for a clip
  and up to 2.75 s for a returning show. Two seconds is too short, and nothing
  between two and three was measured. So a shorter clip never counts as one its
  bucket can air.
- **An owner's break point is never dropped for being too near an end.** One
  within 3 s of either end of its program stays stored and shown where the owner
  put it, and its break airs at the nearest instant that works: 3 s after the
  start or 3 s before the end. A program under 6 s has no such instant, so its
  break airs after it. A point kraziTV found that close is not used. These rules
  and the clip minimum read the server's one prepare lead setting.

### Choosing Breaks

The owner agreed to these on 2026-12-27. All are kraziBrain's.

- **A landing is never remembered.** The search runs again before every program
  and keeps only that program's share of the ad time. Generating in chunks,
  extending the horizon, and regenerating therefore give the same breaks.
- **The programs ahead come from a dry run of kraziPlan** from the current
  state, timed at the preferred ad rate and never stored. A rule change can make
  it wrong by one program; the next search absorbs that.
- **A turn's airtime target does not count ads.** It counts the programs' own
  lengths.
- **A movie's "before" share joins the previous program's after break** when
  movie breaks are **Before and after only**. That whole break is capped at 5
  minutes. A movie with nothing before it drops the share.
- **A between-shows break takes a station ID** when it starts nearer an hour
  than both the program end before it and the predicted program end after it.
- **The cursor's position counts items**, as described above.

## Consequences

- Only one item is still prepared ahead. Each clip's process starts when the
  clip before it has three seconds left.
- **Delivery pauses before a splice, and the viewer does not see it.** A
  prepared process also finishes about three seconds early, so nothing is sent
  until the next commit releases what was held. The longest pause was 3.4 s with
  every clip readable. A viewer who came into the break with a full backlog
  never had less buffered than just before it began. Tests check that buffer,
  not the gap between deliveries.
- A viewer who tunes in near the start of a clip, or just before one ends, has
  almost nothing banked, the state [ADR 0018](0018-join-backlog.md) ties to Plex
  freezing after a tune. The browser and Plex checks must include such a tune.
- A show whose file is deleted or renamed while it airs plays to its next break,
  and the stand-in airs over its later segments. Without breaks it plays to its
  end.
- An unreadable clip loses its airtime. Its card is held ready before its
  boundary since 2026-12-30, so it costs the viewer nothing else; it paused
  delivery for 4.3 s and slipped the timeline by 0.7 s before
  ([ADR 0020](0020-failed-item-stand-in.md#amendment-2026-12-30-a-card-before-the-viewer-runs-out)). A clip whose file is cut off loses its remainder too. It slipped
  the timeline by 2.7 s; since 2026-12-30 its last frame and then the card fill
  its airtime. What it can still cost is in
  [ADR 0020](0020-failed-item-stand-in.md#amendment-2026-12-30-a-file-that-ends-early).
- Every join adds about 33 ms to the timeline, between ordinary programs too, but
  it does not add up. A later item ends that much sooner, usually a frame or two
  and never more than 0.25 s. A show in breaks keeps every frame, because its clips
  give the time back. A viewer stays within about a quarter of a second of the
  schedule, or a second where clips are cut-off files. How it works is in
  [ADR 0021](0021-continuous-splice-timestamps.md#amendment-2026-12-31-what-joins-add-is-given-back),
  and [the measurements](../knowledge_base/break-splice-spike.md#the-lag-at-each-join)
  are in the spike's notes.
- **What clips lose at their ends can be heard only after a broken one.** In a
  healthy break each clip lost under 0.14 s, which nobody should notice. After a
  long clip whose file is cut off, the next three good clips each lost about
  0.25 s, about a syllable, which can be heard if a clip talks or sings right up
  to its end. A lower limit would let slow shows fall behind without end again.
- Changing the prepare lead changes how short a clip may be, and how near an end
  a break may air.

### Known Limits

- **A slow encoder tuned just before a boundary can still lose the end of the
  item before it.** It is still encoding the join backlog when the boundary
  comes. [ADR 0018](0018-join-backlog.md) owns the backlog and what a process's
  startup may cost the item it airs.
- **A cut that leaves less than the prepare lead of a clip**, or of a show
  segment, gives the next item less time to be ready, so delivery may pause for
  the rest of its startup. A software retry
  ([ADR 0023](0023-software-retry-for-hardware-items.md)) has the same effect, because
  it starts only once the hardware process has failed.
- Only software encoding was measured, and only in browsers.
