# Broadcast Diagnostics

Status: Implemented

## Problem

kraziMorph ([spec 0002](0002-broadcast-profile.md)) decides, for every
item, what size, frame rate, filters, and encoder it gets, and why. The
decision is logged as `signal_item_planned`, which an owner never reads.
When a cartoon airs in bars, a film judders, or a channel eats the
processor, the owner has no screen that says what kraziTV did with the
file and which setting, fact, or hint made it do that.

## Goals

- Show, for the item on the air, the source, what kraziTV made of it, and
  the reasons, in the owner's words, on Live Monitor.
- Show when a stand-in is airing and why, and when the channel fell back
  to software encoding.
- Need nothing new from FFmpeg: the plan already has it all.

## Non-goals

- Live processor or bandwidth meters. The Live Monitor memory note's
  "2000s hacker dashboard" is a later idea, not this spec.
- History of past items, or the next one. A session plans the next item only
  three seconds before it airs, too late to be worth a line.
- Any control. Live Monitor reads; the Broadcast tab and the hints dialog
  write.

## Dependencies And Spec Boundary

Reads the plan of [spec 0002](0002-broadcast-profile.md), the encoder
state of [spec 0004](0004-hardware-encoding.md), and the stand-in state
of [ADR 0020](../../../../adrs/0020-failed-item-stand-in.md). Live Monitor
is the program from [MVP spec 0008](../../001-mvp/specs/0008-web-admin.md).

## User-Facing Behavior

Live Monitor gains a **Broadcast** panel under what is on the air. While the
channel is being sent it reads:

```text
Broadcast
  Source      640x480 4:3, 15 fps, MPEG-4, progressive (detected), stereo
  Sending     640x480, 15 fps, H.264 on the processor, Normal quality, Medium effort
  Because     Picture size is Match each show, so the file keeps its size.
              The frame rate follows the file's, so no frame is repeated.
              No graphics chip found that can encode, so the processor does.
              Picture quality comes from the channel's Broadcast tab.
              Effort comes from the channel's Broadcast tab.
              Sound goes out in stereo, the same for every program on the channel.
```

- **Because** lists every reason in the plan, one sentence each, in the order
  kraziMorph applied them. **Sending** names the effort in use, so a
  channel's first program reads **Low effort** with "kraziTV starts a channel
  on Low so it comes on quickly." A hint reads "You marked this file
  interlaced." A fallback reads "The file's details are unknown, so it gets
  the channel's fixed size. Rescan to read them."
- Two sentences of the example give way where they would be false:

  | Instead of                                                     | When                                                 | It reads                                                                                     |
  | -------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------- |
  | Picture size is Match each show, so the file keeps its size.   | The picture airs at a size other than the file's     | "Picture size is Match each show, so the picture airs at its own size, 854x480."             |
  | The same                                                       | It is also scaled down, or gets bars drawn in        | "Picture size is Match each show, so kraziTV starts from the picture's own size, 1920x1080." |
  | No graphics chip found that can encode, so the processor does. | A chip was found but is too slow                     | "The graphics chip found is too slow, so the processor does it."                             |
  | The same                                                       | There was no chip to try, or none had been found yet | "No graphics chip had been found when this started, so the processor does it."               |
  | The same                                                       | A chip has stopped encoding after repeated errors    | The sentence for a hardware encoder failure below                                            |

- While a stand-in airs: **Showing the Programming offline card** with the
  failure's reason in words, as the log has it.
- After a hardware encoder failure: **The graphics chip stopped encoding after repeated
  errors, so the processor is doing it. Test it again in Account Settings.**
- When nobody is watching: **Nothing is being sent; kraziTV encodes only
  while someone watches.**

## Technical Behavior

### Runtime read

`ChannelStreamManagerContract` gains `describe(channelId)`, answering
`undefined` without a worker, else the airing item with its plan, whether a
stand-in is airing and its failure code, and the item's start time. The
failure code never carries FFmpeg's message, which can name a file path. The session keeps the plan on each process binding, as spec 0002 already needs; nothing is
recomputed.

### API

`GET /channels/:id/now` gains `broadcast: BroadcastState | null`, where
null means no worker. `BroadcastState` carries the airing item's source
facts summary, its plan with its reasons, the stand-in state, and the server's encoder state from spec 0004. The route
reads the runtime through the manager, never the database, so the schedule
answer and the runtime answer stay separate fields. With `at` in the query,
`broadcast` is null, because the runtime only knows the present.

### Words

The web app turns each `PlanReason` into one sentence in a single table,
`plan-reason-words.ts`, so every rule kraziMorph can give has owner words
and a test asserts the table covers the union.

## Data Model Impact

None.

## Architecture Boundaries

| Area              | Impact                                                  |
| ----------------- | ------------------------------------------------------- |
| Schedule          | None.                                                   |
| Playout timeline  | None.                                                   |
| Channel state     | The now endpoint gains a runtime field beside it.       |
| kraziBrain        | None.                                                   |
| SignalPackager    | Keeps the plan on each binding; the manager exposes it. |
| Provider adapters | None.                                                   |
| Web app           | The Live Monitor panel and the reason-words table.      |

## Open Questions

None.

Decided on 2026-12-23: the Preview tab does not show plans for upcoming items
in 1.1.

## Acceptance Criteria

- `describe` answers the airing plan, the stand-in state,
  and undefined without a worker, in the manager's unit tests.
- The now route returns `broadcast` null without a worker and the state
  with one, with the plan matching the logged `signal_item_planned`.
- The reason-words table covers every `PlanReason` rule, asserted by type.
- Live Monitor shows the panel as worded above in the browser suite, and
  the wiki's Live Monitor page documents it.
