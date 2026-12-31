# 0021 Splices Continue One Forward Timestamp Timeline

## Status

Accepted on 2026-10-28. Amends
[ADR 0016](0016-prepared-ffmpeg-process.md), whose splices rewrote only
continuity counters, and the splices
[ADR 0020](0020-failed-item-stand-in.md) adds into and out of a stand-in.

Amended on 2026-12-23: sound is written in the smallest packets FFmpeg allows,
so a boundary no longer cuts out up to 0.4 s of it. See
[the amendment](#amendment-2026-12-23-small-sound-packets).

Amended on 2026-12-30: a splice counts the sound frames in the last packet, so
an item that ends in near silence no longer leaves a gap. See
[the amendment](#amendment-2026-12-30-counting-the-last-packets-sound).

Amended on 2026-12-31: what each join adds to the timeline is taken off the end
of a later item, so it no longer adds up. See
[the amendment](#amendment-2026-12-31-what-joins-add-is-given-back).

## Context

A signal session feeds one broadcast signal from successive FFmpeg
processes. Each process stamps its own output from about 1.4 s, so every
splice jumped PTS, DTS, and PCR backward. Plex and FFmpeg recover from a
backward jump: FFmpeg logs `DTS out of order` or `timestamp discontinuity`
and carries on, sometimes misplacing a frame or two after a briefly aired
item.

Browsers do not recover. A browser plays MPEG-TS through Media Source
Extensions, which place every frame by its timestamp. A prototype played
spliced kraziTV-style output through mpegts.js 1.8.2 in Chromium:

| Splice                                                     | Result                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Timestamps restart, as before                              | Picture froze at the first splice; later frames landed on time already played              |
| Shifted by item length, B-frame encodes                    | Froze: a B-frame encode's first DTS is a frame before its first PTS, so two frames overlap |
| Shifted so each stream starts one frame after its own last | Played through every splice, mixed presets and B-frames, with no frame dropped             |

mpegts.js stitches timestamps only at the start of each batch it remuxes,
so a jump inside a batch passes through. The fix has to be in the signal.

## Decision

- **Every splice continues one forward timeline.** Where packets reach the
  session's output, before continuity counters, `MpegTsTimestamps` shifts
  each process's PTS, DTS, and PCR by one offset, so the broadcast signal's
  timestamps only run forward.
- **The session marks each splice.** A commit, a stand-in taking over, and
  a stalled item resuming each call `splice()` before the new packets
  arrive. The first process keeps its own timestamps.
- **The offset is the least that puts every stream after its own last
  frame.** After a splice, the new process's packets are held until each
  stream that aired before has shown its first timestamp, or one stream has
  run half a second ahead of its own first timestamp. The offset then places every
  stream's first DTS and PTS at or after its last PES packet plus that
  stream's PES spacing, learned from the step between its last two, and
  measures PTS from the lowest one held, since a resumed item may return on
  a frame displayed after the B-frames that follow it. One offset for
  all streams keeps audio and video in sync; a stream that started later in
  its process gets a gap of that difference, which players fill.
- **Timestamps wrap at 2^33 as MPEG-TS defines.** Every comparison,
  including the choice between candidate offsets, is modular, so a session running past about 26.5 hours wraps like any
  broadcast.

## Consequences

- Browsers can play a channel's stream across program boundaries, filler,
  black tails, stand-ins, and resumes, which the TV desktop program needs.
  Amended 2026-12-23: this holds as written while the picture keeps its size.
  Native canvas
  ([broadcast profiles spec 0002](../specs/features/005-broadcast-profiles/specs/0002-broadcast-profile.md))
  lets programs change size, and there forward timestamps are not enough.
  mpegts.js holds back the old program's last frames and appends them after
  the new size's initialization segment, so Chromium drops them. When that
  leaves a hole in the buffered picture, the picture stops there for good and
  the clock about three seconds later: 163 of 540 replayed cuts froze. TV now
  seeks past such a hole when its clock reaches one, or when it cannot start
  because playback begins within a quarter second of one, so picture and
  sound go on together. Nothing changes in the signal, which FFmpeg decodes
  cleanly.
- FFmpeg no longer logs backward jumps at splices, and the frames it
  misplaced after a briefly aired item are placed in order.
- A splice delays its first packets by the time between its streams' first
  timestamps: a few frames in practice, and at most half a second of stream
  time once its streams appear. A process that writes only program tables
  is held until the next splice.
- A resumed item continues after the stand-in on the output timeline, so
  the join point, which counts keyframes (ADR 0018), is unchanged.
- `npm run test:ffmpeg` decodes every capture with `expectCleanDecode`,
  which fails on any corrupt frame and on any backward timestamp FFmpeg
  reports at a splice.

## Amendment 2026-12-23: Small Sound Packets

**Every process passes `-pes_payload_size 0`.** By default FFmpeg's MPEG-TS
muxer batches sound until a PES packet holds 2,930 bytes, about 170 to 260 ms
of stereo. That cost a splice twice:

- A process still running when a boundary cuts it loses the batch it was
  filling and the last one it wrote, which is held until the next one starts.
  A session's first process usually starts late, so its boundary cuts it.
- A process that ended by itself wrote a short last packet. The offset assumes
  that packet lasts as long as the step before it, so the next item started
  too late: a hole in both sound and picture of exactly the difference.

Measured on the reference machine with FFmpeg 6.1.1:

| Splice                           | Sound missing before | Sound missing after |
| -------------------------------- | -------------------- | ------------------- |
| First process cut, stereo        | 239-395 ms           | 50-74 ms            |
| The same, tuned mid-program      | 247-376 ms           | 66-205 ms           |
| First process cut, 5.1           | 158 ms               | 74 ms               |
| Process that ended, stereo       | 22-149 ms            | 5-22 ms             |
| Process that ended, 5.1          | 6-43 ms              | 5-22 ms             |
| Black tail into the next program | 69-341 ms            | 107-235 ms          |

- A process tuned mid-program encodes B-frames, whose last displayed frame can
  run well past the last sound sent, so its splice keeps a larger hole.
- It costs about 30 kbit/s in stereo and 50 to 70 kbit/s in 5.1, whose
  bitrate is higher. Muxed from one encode, the frames, their timestamps, and
  the PCRs are identical.
- FFmpeg rounds the size up to one transport packet, 170 bytes, so frames of
  near silence, about 13 bytes each, still share packets of up to about 280 ms.
  A splice after a black tail or filler can therefore still hold the picture
  about a quarter of a second. Nothing audible is lost there.

## Amendment 2026-12-30: Counting The Last Packet's Sound

**The next item starts after the sound frames the last packet really holds**, not
after the length of the packet before it. Near silence shares packets of up to
about 280 ms, and the last one is usually shorter, so a black tail, a card, or
the held end of a cut-off file
([ADR 0020](0020-failed-item-stand-in.md#amendment-2026-12-30-a-file-that-ends-early))
left a gap of 0.14 to 0.26 s after it. Nothing audible was lost, but every such
gap put viewers that much further behind the schedule, for as long as they stayed
tuned. FFmpeg shares a packet only while all its frames fit one transport packet,
so reading that one packet counts them all.

## Amendment 2026-12-31: What Joins Add Is Given Back

Every FFmpeg process sends a little more than its item's airtime: one extra AAC
frame at its start, and the rest of its last sound and picture frames. The next
item starts after all of it, so each join put a viewer who stayed tuned about
33 ms further behind the schedule, about 24 s in a day of 30 joins an hour.

**The session asks a later item's process for that much less.** At each commit it
compares where the output has got to with where the schedule has. The next process
it prepares is asked for less by what the output is behind, not counting what the
airing item adds, which only its end shows. So a viewer stays one or two joins'
worth behind, however many joins there are.

| What airs next                                         | What it gives up                                                            |
| ------------------------------------------------------ | --------------------------------------------------------------------------- |
| Off-air time, or a black tail                          | All of it, from the card or the black, so nothing is lost                   |
| A clip                                                 | All of it, up to 0.1 s, off its end                                         |
| A program whose black tail is too short to give it all | The rest, up to 0.1 s, off the end of its media                             |
| Any other program, or a part of one                    | Only what is past 0.2 s, or past 1 s after a clip, up to 0.1 s, off its end |
| Anything under 2 s                                     | Nothing                                                                     |

- **Only what a process was really asked to leave out counts as given back.** A
  card held for a file that is missing or cannot be read is asked for the same
  shortened time as the file would have been.
- **After a card or a restart takes the place of an item on the air, the next item
  gives up nothing.** Both are timed from when the item was due, which already
  gives the time back.
- **A show is spared** because it may go on after a break from exactly where it
  stopped, and nothing the session is told says whether it will. Its breaks' clips
  give the time back instead, so a show that starts after a clip gives up only what
  is past a second. A channel of whole programs alone settles up to about a third
  of a second behind, after about seven joins, and stays there.
- **A card that starts on the air can start up to a second sooner than it is
  needed**, as one for a cut-off file does. That leaves the viewer up to about a
  second behind. It does not add up, because the next such card waits for what is
  owed.
- **After an interrupted program**, which has already sent up to 3.5 s more, whole
  programs can start well over 0.2 s behind. Each then loses up to 0.1 s at its end
  until the rest is given back. So does the first part of a show that starts that
  far behind with no clip before it.
- **Boundaries do not move.** A shortened process still ends about three seconds
  before its boundary, and the next item still airs on time.
- **What an item covering for a late boundary adds is not given back**, nor
  anything past a second at once
  ([ADR 0020](0020-failed-item-stand-in.md#amendment-2026-12-30-a-file-that-ends-early)).
