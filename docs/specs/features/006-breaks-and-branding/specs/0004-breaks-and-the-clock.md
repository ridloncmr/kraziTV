# Breaks And The Clock

Status: Implemented. Two criteria are not met in every case: ads can cost a show
before a Special more than three hours away, and a break can rarely air at another
size than a show above 1080p. [CLOCK-019](../../../../implementation_plan/006-breaks-and-branding/0004-breaks-and-the-clock.md#the-walk)
has both, and the open faults that touch others.

## Problem

Shows are not half an hour long. In the owner's library the median episode
falls 8.6 minutes short of the next half hour, and a channel that plays them
back to back starts its shows at times like 7:43. Real channels fill the
difference with breaks. Done badly, that is a long block of ads between every
two shows, or an ad in the middle of a sentence.

## Goals

- Air breaks at natural points inside shows, and one between shows.
- Start shows on the half hour as often as the owner's setting asks.
- Recover from drift gradually, and avoid making it worse.
- Decide everything when the schedule is generated, so the guide is right.

## Non-goals

- Finding break points. [Spec 0001](0001-break-detection.md) does.
- Exact starts. A Special is still the only way to promise 8:00 PM.
- Cutting a show or clip short to fit.
- Different breaks for different viewers.

## User-Facing Behavior

### Settings, on the Breaks tab

| Setting                    | Choices, default first                               | Available when                                                     |
| -------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------ |
| **Line up with the clock** | **Every couple of hours**; **Every show**; **Never** | Always                                                             |
| **Commercials air**        | **During and between shows**; **Between shows only** | Commercials isn't empty                                            |
| **Ads in shows**           | **Light**; **Normal**; **Heavy**                     | The clock is on **Never**; otherwise it reads **Set by the clock** |
| **Ads in movies**          | **Light**; **Normal**; **Heavy**                     | Always                                                             |
| **Movie breaks**           | **Throughout**; **Before and after only**            | Always                                                             |
| **Longest break**          | 3 minutes; 1 to 10                                   | Always                                                             |

| Amount     | Ads per hour of show | 22-minute episode | 85-minute movie |
| ---------- | -------------------- | ----------------- | --------------- |
| **Light**  | 4 min                | 1.5 min           | 6 min           |
| **Normal** | 10 min               | 4 min             | 14 min          |
| **Heavy**  | 16 min               | 6 min             | 23 min          |

The tab shows what the settings do to the channel's own next few hours, using
the existing schedule preview.

### What viewers see

- Mid-show break: bumper out, commercials, promo, bumper in, show.
- Between shows: commercials or filler, promo, station ID, next show.
- A bucket that is empty is simply left out.
- The guide lists a show from its start to the next show's start, breaks
  included, as a cable guide does.

A channel with only promos, bumpers, or station IDs airs at most one of each kind
per break between shows, the station ID only in the break nearest an hour, and
does not line up with the clock: those are too short to fill the time. Lining up needs commercials or filler.

## Technical Behavior

### How much

kraziBrain looks ahead over the programs already chosen by kraziPlan, up to
three hours or one program, whichever is longer. For each program end and each
half hour it could reach, it computes the ad time needed per hour of show, and
picks one candidate:

| Clock setting             | Allowed ads per hour | Picks                             |
| ------------------------- | -------------------- | --------------------------------- |
| **Every couple of hours** | 1–10 min             | The rate closest to 5 min         |
| **Every show**            | 0–25 min             | The soonest program end           |
| **Never**                 | —                    | No landing; uses **Ads in shows** |

The ad time is spread over the programs up to that landing in proportion to
their length. With no candidate, one program airs at the preferred rate (5 min,
or 10 on **Every show**) and the search starts again after it. A program
starting within 30 seconds of the half hour is on time.

There is no separate catch-up mode. Lateness is just a different starting
point, so the same search recovers from it with lighter or heavier breaks.

Simulated on 2026-12-25 with the owner's real runtimes (144 shows and 721
movies, in runs of three episodes), **Every couple of hours** averaged about 5
minutes of ads per hour. Half were on time again within 2.5 hours and 90%
within 3 hours on a TV-only channel, or 3.5 hours with every fourth program a
movie. The longest gaps were 7 and 9 hours, so this is a goal and not a
promise. The simulation gave movies the same rate as shows and assumed any
break length was possible.

### Movies

A movie takes its own amount. The search may move it by up to a quarter to
reach a half hour, and otherwise lets it end off the clock for the programs
after it to absorb. An 85-minute movie on **Light** takes 5 minutes and ends
at 90; on **Normal** it takes about 14 and ends off the clock.

**Before and after only** splits the amount between the break before the movie
and the one after. Each is capped at 5 minutes, and the rest is dropped.

A program is a movie when its `content_type` says so. An unmatched file of 70
minutes or more counts as one.

### Where

- The number of breaks is the amount divided by **Longest break**, rounded up.
  Eight minutes makes three breaks: two inside and one after.
- The break after a program is the only one between it and the next.
- Inside a program, pick the trusted break points nearest to even spacing, at
  least 5 minutes apart in a show and 15 in a movie. Between two about equally
  close, one the owner set beats a found one, and one with black or silence
  beats a chapter mark alone.
- With too few points, mid-show breaks grow to at most twice **Longest
  break**, and the rest airs after the show.
- With no trusted point, or on **Between shows only**, it all airs after.
- A single break airs inside the show when it has a point for it.
- A break point the owner set is never dropped for being too near an end. One
  within 3 seconds of the start or end of its program stays where the owner put
  it in Break Finder, and its break airs at the nearest instant that works, 3
  seconds in from that end. A program under 6 seconds has no such instant, so
  its break airs after it. A point kraziTV found that close is not used.

### What

- A clip shorter than 3 seconds never airs, because what follows it could not be
  ready in time.
- Clips play whole. A break is as long as the clips in it, so it may miss its
  target by a few seconds; the next search absorbs that.
- Each bucket plays in shuffle cycles, as random collections do, so every clip
  airs before one repeats. One whose turn comes outside its hours loses that turn
  until the next cycle, so night-only ads never hold up the day's. A clip never
  airs twice in one break, nor in two breaks running while another could air,
  whichever buckets it is in. One too long for the breaks that come keeps its
  claim until one can take it, however many cycles pass. Once any series has a
  bumper of its own, a bumper held back because the break before aired it, at 17
  of a show's breaks without airing there, airs at that show's next break anyway,
  so no show with a bumper of its own goes without one for good.
  Bumpers going to a break and coming back have separate cycles, and a **Coming
  back** bumper never airs between shows.
- Filler airs only between shows: while the time left is longer than **Longest
  break**, and again once commercials stop, whether they ran out or the next is
  too long for the time left. That commercial keeps its turn. Filler goes on in
  shuffle order while each clip brings the break closer to its target; one that
  would run past the target stays out when commercials would end the break nearer
  to it.
- One promo per break. One station ID in the between-shows break nearest each
  hour.
- Newly found break points are used only as the schedule extends. They never
  regenerate entries, since a break scan can run for days.
- Choices come from a seed, so the same inputs always give the same breaks.

### Around Specials and interruptions

- A program with its breaks must end before a Special starts. Breaks
  shrink, to none if needed, so that a show which fits without them still airs.
  They grow within the setting's limits to fill a gap, and what remains is off
  air.
- Programs inside a Special get no breaks in 2.0.
- An interruption cuts whatever is airing, clips included.

### Transmission

[ADR 0025](../../../../adrs/0025-breaks-inside-a-schedule-entry.md) decides this and holds the detail:

- **Breaks are persisted with the entry that owns them**, clips included, when
  the entry is generated. Deriving them on demand would let an edited bucket
  rewrite an airing show.
- An entry's end includes its breaks. One entry expands into program segments
  and clips, each a playout item.
- The playout cursor gains a position within the entry. Join offsets, cuts, and
  the regeneration boundary work on the entry as a whole, so an airing show
  keeps its remaining breaks.
- SignalPackager receives each item as it does today, one FFmpeg process per
  clip, and never learns why it was chosen.
- **Clips air on the canvas of the show their break belongs to**, scaled to fit
  with bars, the break after a show included. This is an exception to native canvas. Without it a break
  changes the picture size several times a minute.
- A clip's volume is matched to the show. The break scan measures a show's
  loudness; a clip's is measured by the same service soon after it becomes a clip, ahead
  of shows, since clips are short. Anything else in a bucket, such as a cartoon used as filler, is
  measured too. One not measured is assumed typical and never
  raised: it is lowered inside a show measured quieter than that, and otherwise
  keeps its own volume. A show or movie skipped for its
  [chapter marks](0001-break-detection.md#skipping-files-with-chapter-marks) has
  no measurement, so a typical loudness is assumed.
- A missing or failing clip gets the ordinary stand-in. So does each part of a
  show whose file goes missing or turns out shorter while it airs: the breaks
  still air and the channel stays on.

## Data Model Impact

- `channel_break_settings`: one row per channel, with defaults when absent.
- `schedule_entry_breaks`: entry, position, offset into the media, or null for
  the break after it.
- `schedule_break_clips`: break, position, media item or generated clip,
  kind, duration.
- `schedule_entries.ends_at` now includes breaks; `duration_ms` keeps the
  media's length.
- What the last break aired, stored with each entry as it stood after that
  entry's breaks.
- Shuffle progress: one row per channel, cycle key and entry sequence number,
  only for the keys that entry's breaks moved. Regeneration reads each key's
  newest row up to the last kept entry. The rows are not deleted with the entry,
  because an ended one may hold a key's newest. Clip rows cannot rebuild it.
- A measured loudness per media item.

## Architecture Boundaries

| Area              | Impact                                                                   |
| ----------------- | ------------------------------------------------------------------------ |
| Schedule          | Entries last longer than their media and own their breaks.               |
| Playout timeline  | One entry becomes several items.                                         |
| Channel state     | Reports the clip airing and the show it belongs to.                      |
| kraziBrain        | Owns amount, placement, choice of clips, and lining up.                  |
| SignalPackager    | Airs short items back to back, fits clips to a canvas, matches loudness. |
| Provider adapters | List shows with breaks included; never list a clip.                      |

## Open Questions

- None. [ADR 0025](../../../../adrs/0025-breaks-inside-a-schedule-entry.md) answers whether each clip can be its own
  FFmpeg process: it can. The owner's Plex watch at the end may reopen it.

## Acceptance Criteria

- Five 22-minute episodes on **Every couple of hours** starting at 8:00 end at
  10:00, within the clips' rounding.
- One 22-minute episode on **Every show** gets about 8 minutes: two breaks
  inside and one after.
- A channel starting 10 minutes late with 22-minute episodes on **Every show**
  is back on the half hour within two episodes.
- An 85-minute movie on **Light** ends at about 90 minutes, and on **Normal**
  is never stretched to two hours.
- No program has a break at an untrusted point, and no two breaks air
  between two programs.
- No show or clip is cut short by lining up.
- A show that fits before a Special without breaks airs, with whatever breaks still
  fit.
- A bucket with night-only ads keeps airing its other ads all day.
- The picture changes size at the start of a show, and never between clips.
- The same inputs generate the same breaks and clips.
- Finishing a break scan changes no entry already generated.
- Editing a bucket never changes the entry airing, its remaining breaks included.
- A show marked missing while it airs plays on wherever its file can still be
  read, its breaks still air, and nobody watching is disconnected.
- Tuning in during a break joins the clip at the right offset, and the show
  resumes at the frame it left.
- The guide and XMLTV list no clip and leave no gap where one airs.
- A real-FFmpeg test plays an HD show through a break of SD clips without
  a gap, and TV in a browser plays the same signal without freezing.
