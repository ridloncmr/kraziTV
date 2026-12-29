# Generated Promos

Status: Draft

## Problem

"Tonight at 8" is what makes a channel feel alive, but a promo is about one
airing of one show. Nobody can handcraft them for a schedule that kraziTV
generates.

## Goals

- Promos for the channel's own upcoming shows, with no work by the owner.
- Never advertise something that will not air when the promo says.

## Non-goals

- Promos for other channels. That can come later.
- Choosing the best scene, or narration.
- Replacing the owner's own promos. Both can be in the bucket.

## User-Facing Behavior

- **Make them for me** in the Promos bucket turns them on.
- A promo is 15 seconds of an upcoming show with its title, when it airs, and
  the station logo: "The Office. Tonight at 8:00."
- When reads **Next**, **Tonight at 8:00**, **Today at 2:00 PM**, **Tomorrow at
  8:00 PM**, or **Friday at 8:00 PM**, in the programming timezone. **Next** is
  the next program. **Tonight** is today from 6 PM, or before 5 AM the coming
  night, and is the only form without AM or PM.
- The show's name and when sit on a dark band across the lower third. The logo
  sits in the corner and at the size the channel's bug settings name, fully
  solid, whether or not the bug is on. With no logo, the channel's name is drawn
  there.
- With the owner's own promos in the bucket too, each break's one promo is a
  generated one or the owner's next, about half each. With only one promo of the
  owner's that can air, theirs gets less than half, because a generated one airs
  rather than the same promo in two breaks running
  ([spec 0004](0004-breaks-and-the-clock.md)).
- **Make them for me** has hours like anything else in a bucket. A promo is made
  only for a break that starts inside them.
- A channel with one show airs no generated promos: it could only advertise the
  show the break is in. The dialog says so.
- **Sound**, in the same dialog, sets what the channel's promos play: **Scene
  sound** (the default), one of the built-in music beds of
  [spec 0006](0006-station-branding.md), **Use my own…**, or **No sound**.
- **Promote this show**, ticked at first, is in each show's settings on the
  **Lineup** tab. Unticking it keeps that show out of this channel's promos and
  changes nothing about when it airs. On a wheel it covers every member. A
  Special is always eligible.
- **Preview** plays a promo for the channel's next promotable program, worded
  **Next**, with the sound chosen in the dialog, saved or not. A channel with
  none says so.

## Technical Behavior

- kraziBrain picks an airing 30 minutes to 2 days after the promo: a Special's
  first program, then a movie, then the first episode of a turn. The soonest in
  the best class wins, after leaving out the show the break belongs to and the
  last three shows promoted. With nothing left, the last-three rule is dropped.
  An infomercial is never advertised. The schedule reaches 72 hours past now, so
  3 days past a promo are never all generated before it airs.
- A show's name is an episode's series name, else the entry's title. Two
  programs are the same show when they share a series or a file, as for a show's
  own bumper ([spec 0006](0006-station-branding.md)).
- Time is worded for the moment the promo airs, not when it was chosen.
- The picture comes from 10% to 40% of the way into the program, to avoid the
  ending. It starts just after a trusted break point there
  ([spec 0001](0001-break-detection.md)), or else a
  quarter of the way in.
- Words are drawn when the promo airs, on an excerpt played straight from the
  show's file. Nothing is rendered ahead.
- The promo is stored in its break with the airing it advertises: the file, its
  start, and its show. Before it airs, it is checked against the current
  schedule, and again if the schedule changes after it is prepared. It is still true when the channel has an entry for that file at that
  start, so a regeneration that leaves the airing where it was keeps the time.
  If the airing has moved or gone, the promo drops its time and reads "The
  Office. Only on kraziTV." Its length never changes, so nothing after it moves.
- A file with no picture, one that is not playable, or one shorter than 2
  minutes is skipped.
- **The spot is held first and filled later.** A break is generated with 15
  seconds held for a promo. The spot is filled once the schedule reaches 2 days
  past it, in the same transaction as the entries that got it there, so it has
  its show about a day before it airs and the same schedule always gives the
  same promos. Its length never changes, so nothing after it moves.
- When nothing in those 2 days can be advertised, the fill chooses, by seed, a
  file of another promotable show from the channel's lineup, and the promo airs
  with the no-time words. A show that airs only under a rule is never chosen this
  way, so a Christmas show is not promoted in July.
- A break holds a spot only when the lineup has a promotable show other than the
  one the break belongs to, not counting shows that air only under a rule.
- A spot still empty when it airs, or whose file is gone, airs the ordinary
  stand-in for its 15 seconds.
- Unticking **Promote this show** regenerates the future, as any lineup change
  does, and fills again the airing entry's promos for that show that have not
  aired. One that
  nothing else can fill keeps its promo until that entry ends. The promo on the
  air keeps what it has.
- Music replaces the scene's sound rather than playing over it. Either is matched
  in volume like any other clip: a built-in bed's loudness ships with it, the
  owner's file is measured once when chosen, and scene sound uses the show's own
  measurement, else the typical loudness.
- Sound is read when a promo is selected and never stored with the spot. A
  changed choice shows from the next promo prepared after the save and
  regenerates nothing.

## Data Model Impact

- `channel_break_settings` gains the promo sound choice.
- A programming source assignment gains whether it may be promoted, true by
  default.
- `schedule_break_clips` can name a promo: the advertised file, its start, its
  show and assignment, and the excerpt's start. All are empty while the spot is
  held.

## Architecture Boundaries

| Area              | Impact                                                       |
| ----------------- | ------------------------------------------------------------ |
| Schedule          | Read to choose what to advertise.                            |
| Playout timeline  | A promo is a clip whose media is part of a show's file.      |
| Channel state     | Reports it as a promo.                                       |
| kraziBrain        | Chooses the airing and excerpt, and checks it is still true. |
| SignalPackager    | Plays the excerpt and draws the words and logo it is given.  |
| Provider adapters | None.                                                        |

## Open Questions

None.

## Acceptance Criteria

- A promo's words match the guide at the moment it airs.
- Regenerating the schedule after a promo was chosen never airs a wrong time.
- No promo comes from the last 60% of a program.
- A channel with one show airs no generated promo.
- A promo never advertises another channel or the show it interrupts.
- The same schedule produces the same promos.
- A show with **Promote this show** unticked never appears in a promo from the
  moment it is saved, except one already airing, or one in the airing show that nothing
  else can replace. Its airings do not change.
- Each sound choice is what a viewer hears, and **No sound** leaves no gap in the
  signal.
- A held spot is filled before it airs, and filling it moves nothing.
