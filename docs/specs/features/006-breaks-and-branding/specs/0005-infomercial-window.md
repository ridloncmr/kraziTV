# Infomercial Window

Status: Draft

## Problem

Overnight, real channels hand the schedule to infomercials and quietly get
back on time. kraziTV has rules that could play infomercials at 2 AM, but the
owner thinks of them as part of a channel's ads, not as a rule about shows,
and wants them set up beside the other buckets.

## Goals

- Set up infomercials from the Breaks tab alone.
- Give the channel one time of day when a long catch-up block is allowed.

## Non-goals

- More than one window per channel.
- Listing the window among the channel's rules.

## User-Facing Behavior

- The Infomercials bucket has a **From** and **To** time, 2:00 AM and 5:00 AM at
  first, every day.
- During the window infomercials replace the channel's normal shows. The first
  one starts when the show airing at **From** ends.
- Each infomercial is listed in the guide by its title. An owner who wants
  "Paid Programming" ticks **Hide titles in the guide**.
- With nothing in the bucket there is no window, and no long block ever airs.
- The **Week** tab shows the window as **Infomercials**, and clicking it opens
  the Breaks tab.

## Technical Behavior

- kraziBrain treats the window as a source that takes over, above every rule's
  priority and below Specials. No `programming_rules` row is stored, so the
  Rules list never shows something the owner did not make there.
- Rotation of the channel's shows pauses and picks up where it left off.
- Infomercials play in shuffle cycles, whole, and never have breaks inside.
- **The catch-up block.** At the first program end in the window, if the
  channel is not on time, one break of commercials and filler runs to the next
  half hour, up to 29 minutes. It is the only break allowed past the limits in
  [spec 0004](0004-breaks-and-the-clock.md). It is skipped when **Line up with
  the clock** is **Never**, or when there are no commercials or filler.
- Within the window, breaks between infomercials line up every half hour.
- The last infomercial must end by **To** when one fits; otherwise normal
  shows start early rather than late.

## Data Model Impact

- `channel_break_settings` gains the window's start and end minutes and the
  hide-titles choice.

## Architecture Boundaries

| Area              | Impact                                                |
| ----------------- | ----------------------------------------------------- |
| Schedule          | Infomercials are ordinary guide-visible entries.      |
| Playout timeline  | None beyond spec 0004.                                |
| Channel state     | None beyond spec 0004.                                |
| kraziBrain        | Owns the window's precedence and the catch-up block.  |
| SignalPackager    | None.                                                 |
| Provider adapters | List infomercials, titled or as **Paid Programming**. |

## Open Questions

- If the owner has a rule for the same hours, such as a horror block to 4 AM,
  should the window really win? This spec says yes, because the window is the
  more specific choice.
- Should the window choose days, such as weeknights only?

## Acceptance Criteria

- A channel 17 minutes past the half hour at 2 AM is on time after one block.
- No break outside the window is longer than spec 0004 allows.
- An empty bucket changes nothing about the overnight schedule.
- A Special inside the window airs at its exact time.
- Shows resume after the window at the episode they would have played before it.
- The window is right on both daylight-saving changes.
