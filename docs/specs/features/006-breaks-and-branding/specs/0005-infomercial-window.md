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

- More than one window per channel, or different days. It is every day in 2.0.
- Listing the window among the channel's rules.

## User-Facing Behavior

- The Infomercials bucket has a **From** and **To** time, 2:00 AM and 5:00 AM at
  first, every day.
- During the window infomercials replace the channel's normal shows. The first
  one starts when the show airing at **From** ends.
- Each infomercial is listed in the guide by its title. An owner who wants
  "Paid Programming" ticks **Hide titles in the guide**.
- The window wins over the channel's rules. When it covers hours a rule with shows would
  program, the bucket says so in place: "This replaces your Horror rule from
  2 AM to 4 AM."
- With nothing in the bucket there is no window, and no long block ever airs.

### On the Week tab

This section owns how the window looks on the **Week** tab of
[programming spec 0016](../../002-programming/specs/0016-week-view-of-rules.md),
and is built with that tab. Nothing else in this spec waits for it.

- The window is one block a night from **From** to **To**, labeled
  **Infomercials**, in a color no rule uses. It shows only while the bucket gives
  a window.
- Clicking it selects it like any block. Its **Details** say when it runs, that
  the show airing at **From** finishes first, and which rules it replaces.
  Double-clicking it, or pressing Enter, opens the **Breaks** tab.
- It is never **Nothing can air** or **Regular lineup**, and the summary line and
  **Not this week** leave it out.

## Technical Behavior

- kraziBrain treats the window as a source that takes over, above every rule's
  priority and below Specials. No `programming_rules` row is stored, so the
  Rules list never shows something the owner did not make there.
- kraziBrain's rule week reports the window as its own kind of segment, using the
  same function generation asks. That segment has no active rules and lists every
  rule that applies as outranked.
- Rotation of the channel's shows pauses and picks up where it left off.
- Infomercials play in shuffle cycles, whole, and never have breaks inside.
- **The catch-up block.** At the first program end in the window, if the
  channel is not on time, one break of commercials and filler runs to the next
  half hour, up to 29 minutes. It is the only break allowed past the limits in
  [spec 0004](0004-breaks-and-the-clock.md). It is skipped when **Line up with
  the clock** is **Never**, when there are no commercials or filler, or when no
  infomercial could start after it, by its hours and **To**. It is also
  the only break that may repeat a clip, once every one allowed at that hour has
  played, and never back to back.
- Within the window, breaks between infomercials line up every half hour.
- The last infomercial must end by **To** when one fits; otherwise normal
  shows start early rather than late. One longer than the window is never used, and
  one that does not fit never keeps the night from having any.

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

None.

## Acceptance Criteria

- A channel 17 minutes past the half hour at 2 AM is on time after one block.
- No break outside the window is longer than spec 0004 allows.
- A channel with few ads still reaches the half hour in the catch-up block.
- An infomercial that is too long, or outside its hours, never stops another from
  airing.
- An empty bucket changes nothing about the overnight schedule.
- A rule that overlaps the window gives way to it, and the bucket names the rule
  and the hours it loses.
- A Special inside the window airs at its exact time.
- Shows resume after the window at the episode they would have played before it.
- The window is right on both daylight-saving changes.

With the **Week** tab, and accepted by programming spec 0016:

- The week shows **Infomercials** each night from **From** to **To**, on both
  daylight-saving nights too, and nothing for an empty bucket.
- Double-clicking it opens the Breaks tab, and its details name the rules it
  replaces.
