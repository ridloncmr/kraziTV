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
- When reads **Next**, **Tonight at 8:00**, **Tomorrow at 8:00**, or
  **Friday at 8:00**, in the programming timezone.
- **Preview** plays a promo for the channel's next show.

## Technical Behavior

- kraziBrain picks an airing 30 minutes to 3 days ahead, preferring Specials
  and movies, then the start of a run of episodes. It avoids the show the
  break is inside and the last few shows promoted.
- Time is worded for the moment the promo airs, not when it was chosen.
- The picture comes from 10% to 40% of the way into the program, to avoid the
  ending. It starts just after a trusted break point there
  ([spec 0001](0001-break-detection.md)), or else at a silence.
- Words are drawn when the promo airs, on an excerpt played straight from the
  show's file. Nothing is rendered ahead.
- The promo is stored in its break with the airing it advertises. Before it
  airs, it is checked against the current schedule. If that airing has moved
  or gone, the promo drops its time and reads "The Office. Only on kraziTV."
  Its length never changes, so nothing after it moves.
- A show with nothing suitable is skipped.

## Data Model Impact

- `schedule_break_clips` can name a promo: the advertised entry, and the
  excerpt's start.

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

- Generating a promo needs the schedule beyond the break it sits in, and
  coverage may not reach that far. Choose promos in a second pass over
  generated entries, or only from what exists?
- Should an owner be able to stop one show from being promoted?

## Acceptance Criteria

- A promo's words match the guide at the moment it airs.
- Regenerating the schedule after a promo was chosen never airs a wrong time.
- No promo comes from the last 60% of a program.
- A promo never advertises another channel or the show it interrupts.
- The same schedule produces the same promos.
