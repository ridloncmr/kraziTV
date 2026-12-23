# Broadcast Profile And kraziMorph

Status: Implemented

## Problem

SignalPackager packages every playout item the same way:
[`encodedOutput`](../../../../../packages/signal/src/ffmpeg/packaging/arguments/ffmpeg-arguments.ts)
scales and pads it to 1920x1080, encodes H.264 with x264's default `medium`
preset at its default quality, and never deinterlaces. The owner has no
control, and the result is wrong in both directions:

- A 640x480 cartoon is upscaled by FFmpeg's bicubic scaler and encoded at
  1080p cost, 5.7 CPU-seconds per second of media on the reference machine,
  when encoding it at its own size costs 0.9 and the owner's TV would
  upscale it better.
- An interlaced recording is encoded as progressive frames and combs on
  motion.
- An owner with an older server cannot trade quality for CPU, and an owner
  with a strong one cannot ask for more than 1080p.

[The spike](../../../../knowledge_base/native-canvas-spike.md) verified
that a session can change frame size and aspect at a splice without
changing the splice, join, or stand-in code, and that every tested consumer
plays on.

## Goals

- Give each channel a broadcast profile an owner can set in words, with
  **Auto** as the default that needs no FFmpeg knowledge.
- Air every item at its native canvas: its own display size, aspect, and
  frame rate, scaled down to the channel's ceiling, never scaled up.
- Deinterlace when the source facts say interlaced.
- Let the owner choose quality and encoder speed per channel.
- Resolve every decision in one deterministic, pure function, the packaging
  plan, that records why it chose what it chose.
- Keep the broadcast as continuous and reliable as today: unknown facts fall
  back to today's packaging, and a profile change never cuts an airing
  item.

## Non-goals

- Stream copy, remux, or any output that skips the encoder.
- Codec, pixel format, or audio layout changes at a splice: the output
  stays H.264 8-bit with AAC 48 kHz stereo on one channel.
- Hardware encoders. [Spec 0004](0004-hardware-encoding.md) extends the
  encoder choice; this spec leaves a seam for it and nothing more.
- Owner-set source facts. [Spec 0003](0003-source-hints.md) adds them as
  one more input to the plan.
- Per-collection or per-show profiles.
- Changing how filler is worded or timed, how stand-ins are chosen, or the
  join backlog.
- Showing the plan to the owner. [Spec 0005](0005-broadcast-diagnostics.md)
  puts it on Live Monitor; this spec only logs it.

## Dependencies And Spec Boundary

Reads source facts from [spec 0001](0001-source-facts.md). Builds on the
signal session of [MVP spec 0006](../../001-mvp/specs/0006-signal-packager.md)
and keeps [ADR 0016](../../../../adrs/0016-prepared-ffmpeg-process.md),
[ADR 0018](../../../../adrs/0018-join-backlog.md),
[ADR 0020](../../../../adrs/0020-failed-item-stand-in.md), and
[ADR 0021](../../../../adrs/0021-continuous-splice-timestamps.md) as they
are. Per [ADR 0005](../../../../adrs/0005-signal-packager-package-boundary.md)
the decision engine is SignalPackager's; the profile is server
configuration the server reads and hands to the session when it starts.

## Vocabulary

| Term                   | Meaning                                                                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Broadcast profile**  | A channel's output settings: resolution ceiling, quality, encoder speed, deinterlace policy, and canvas policy. Channel-global; one per channel, defaults when no row exists. |
| **kraziMorph**         | The engine in `packages/signal` that resolves a broadcast profile and an item's source facts into a packaging plan. Code in `packages/signal/src/krazi-morph/`.               |
| **Packaging plan**     | kraziMorph's output for one item: the canvas, filters, encoder settings, and a reasons list. The argument builder turns a plan into argv and makes no decision of its own.    |
| **Native canvas**      | The canvas an item gets when nothing limits it: its display size and aspect from its source facts.                                                                            |
| **Resolution ceiling** | The largest frame height a channel airs, as a named step. An item above it is scaled down keeping its aspect; one below it is never scaled up.                                |

My Channels labels the broadcast profile tab **Broadcast**; code and docs
say broadcast profile.

## User-Facing Behavior

### The Broadcast tab

Channel Properties gains a **Broadcast** tab after **General**, shown for
every channel. It is a form with the property-sheet footer, OK, Cancel, and
Apply, like **General**. Top to bottom:

| Control             | Choices, default first                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| **Picture size**    | **Match each show, up to** a size, or **Always** a size. Sizes: **1080p**, 720p, 480p.             |
| **Picture quality** | **Normal**; **Sharper**, uses more bandwidth; **Lighter**, smaller and a little softer.            |
| **Effort**          | **Medium**; **Low**, easiest on your computer; **High**; **Highest**, needs a very fast processor. |
| **Interlacing**     | **Fix combing when found**; **Leave as is**; **Always fix**.                                       |
| **4:3 shows**       | **Keep their shape**; **Fit a widescreen picture**.                                                |

Under the controls one sentence reads **Changes take effect the next time
the channel starts.**, with **Restart channel now…** beside it, the same
pattern as **Rebuild the schedule…** on Preview.

- **Picture size.** **Match each show** is the native canvas: every item
  airs at its own display size, aspect, and frame rate, scaled down to the
  chosen size and never up. **Always** forces every item onto one 16:9
  canvas of that size at 30 fps, which is today's behavior at 1080p; it exists for a player that
  misbehaves on size changes, and the help text says so.
  [Spec 0004](0004-hardware-encoding.md) adds **1440p** and **4K**, shown
  only while a hardware encoder is active, because software x264 cannot
  encode them in real time on most machines.
- **Picture quality** maps to x264's constant-rate factor: **Sharper** 20,
  **Normal** 23, **Lighter** 26. Normal is today's default.
- **Effort** maps to x264 presets: **Low** `veryfast`, **Medium** `medium`,
  **High** `slow`, **Highest** `slower`. Medium is today's default. The help
  text says what it costs in words: "Low uses about a third of the
  processor time of Medium at 1080p." While **Highest** is chosen, a warning
  under the control reads "Highest needs a very fast processor for 1080p. If
  playback stutters, choose Medium." It never blocks saving. On the reference
  machine, with nothing else running, a 1080p film encoded at 2.57 times real
  time on Medium, 2.04 on High, and 1.11 on Highest. The first program after
  a channel starts uses Low whenever it is joined in progress, because a
  viewer is waiting on it, and the help text says so.
- **Interlacing** is deinterlacing. **Fix combing when found** deinterlaces
  items whose source facts, from the file's header or the scan's
  detection, or hints say interlaced. **Leave as is** turns it off.
  **Always fix** deinterlaces every item, for a library full of rips the
  detector could not judge, at the cost of softening progressive content.
  The help text says "Interlaced video from DVDs and old broadcasts shows
  comb-like stripes on movement. kraziTV fixes it when it knows a file
  needs it."
- **4:3 shows** chooses between the native canvas, where a 4:3 item is a
  4:3 picture and the player adds its own side bars, and a 16:9 canvas with
  the bars drawn in, which is today's look. It applies only under **Match
  each show**; **Always** draws bars.
- Saving a profile changes nothing on the air. **Restart channel now…**
  opens a window dialog that says "Viewers watching now are
  disconnected and must tune in again.", as the rebuild dialog does, and offers
  **Restart** and **Cancel**.

### What the owner sees on the air

- Under **Match each show**, a 640x480 cartoon airs as a 640x480 picture,
  a 1080p show as 1080p, and a 4K movie as 1080p on a channel capped at
  1080p. A film airs at 23.976 fps and a sitcom at 29.97, with no repeated
  frames. The picture changes size, shape, and rate at program boundaries;
  the owner's TV or Plex handles each.
- Filler, black tails, and stand-ins take the canvas of the item they
  belong to or follow, so an off-air card after a 4:3 show is 4:3 and a
  black tail never changes the picture's shape mid-program.
- Off-air and **Programming offline** cards scale their text to the picture, so
  the whole message fits at every size.
- An item whose source facts are unknown airs as today: scaled to a 16:9
  canvas at the ceiling, not deinterlaced. Nothing is guessed.

## Technical Behavior

### Profile

A `channel_broadcast_profiles` table, one row per channel, created on the
first save:

| Column                     | Values                                              |
| -------------------------- | --------------------------------------------------- |
| `channel_id`               | primary key, references `channels`                  |
| `size_mode`                | `auto`, `fixed`                                     |
| `ceiling`                  | `480`, `720`, `1080`; spec 0004 adds `1440`, `2160` |
| `quality`                  | `better`, `normal`, `smaller`                       |
| `effort`                   | `low`, `medium`, `high`, `highest`                  |
| `deinterlace`              | `when_needed`, `never`, `always`                    |
| `narrow_aspect`            | `native`, `pillarbox`                               |
| `created_at`, `updated_at` |                                                     |

A channel without a row has `auto`, `1080`, `normal`, `medium`,
`when_needed`, `native`. The API is
`GET` and `PUT /channels/:id/broadcast-profile`, validated like
programming settings.

A session uses one profile from start to stop. The server's playout adapter
reads it in the same snapshot as the current item and returns it as
`broadcastProfile` on `CurrentPlayoutResult`. The worker passes it to
`SignalPackager.start(initialItem, broadcastProfile)`, and the session keeps
it for every later item. Following items never carry a profile, so a save
cannot change a running broadcast, and kraziBrain never sees one.

**Restart channel now** calls `POST /channels/:id/broadcast-restart`, which uses the
channel stream manager's administrative stop
([ADR 0008](../../../../adrs/0008-shared-active-channel-stream-workers.md))
through the existing `stopChannelUnderLock` with the reason `interrupted`,
which leaves the channel enabled. A stop that does not settle answers the
existing retryable `channel_runtime_cleanup_failed`. The next tune starts a
worker with the saved profile. A channel nobody is watching has no worker, so
the restart succeeds and does nothing.

### kraziMorph and the packaging plan

`packages/signal/src/krazi-morph/` holds one pure function:

```ts
planPackaging(
  item: SignalPlayoutItem,
  context: {
    profile: BroadcastProfile;
    startsSession: boolean;
    /** The plan of the item before this one; undefined for a session's first. */
    previous: PackagingPlan | undefined;
  },
): PackagingPlan
```

```ts
type PackagingPlan = {
  canvas: { width: number; height: number };
  /** Frames per second as a ratio; the GOP is one second at this rate. */
  frameRate: { num: number; den: number };
  deinterlace: boolean;
  video: { encoder: "libx264"; preset: string; crf: number };
  reasons: PlanReason[];
};
type PlanReason =
  | { rule: "native_canvas"; from: string; to: string }
  | { rule: "native_frame_rate"; fps: string }
  | {
      rule: "default_frame_rate";
      because: "fixed" | "unknown" | "too_low";
    }
  | { rule: "ceiling"; ceiling: number }
  | { rule: "fixed_canvas" }
  | { rule: "pillarbox" }
  | { rule: "unknown_facts"; fallback: "default_canvas" }
  | { rule: "no_video" }
  | { rule: "previous_item" }
  | { rule: "deinterlace"; because: "header" | "detected" | "hint" | "always" }
  | { rule: "quality"; crf: number }
  | { rule: "effort"; preset: string }
  | { rule: "startup"; preset: "veryfast" };
```

Rules, in order, each adding a reason:

1. **Canvas.** Under `fixed`, the canvas is the ceiling's 16:9 frame. Under
   `auto` with known facts, the canvas is the item's display size, computed
   from width, height, and sample aspect ratio into square pixels, rounded
   to even numbers, scaled down to fit the ceiling's height and the 16:9
   width at that height, never scaled up. A display aspect narrower than
   16:9 under `pillarbox` widens the canvas to 16:9 at the item's height
   and the filter pads. Unknown facts give the ceiling's 16:9 frame and the
   `unknown_facts` reason; a file with no video stream gives the same frame
   and `no_video`.
2. **Frame rate.** Under `auto` with a known source frame rate of 10 fps or
   more, the item's rate, halved until it is at most 60; otherwise 30. The GOP and minimum keyframe
   interval are that many frames, so there is one keyframe per second at
   every rate, which the join backlog counts on
   ([ADR 0018](../../../../adrs/0018-join-backlog.md)). So 120 fps phone video airs at 60.
3. **Deinterlace.** `when_needed` with facts `interlaced`, or `always`:
   `bwdif=mode=send_frame` before the scale. Otherwise none.
4. **Encoder.** `quality` to CRF and `effort` to preset as the tab says. A
   session's first process that bursts its join backlog
   ([ADR 0018](../../../../adrs/0018-join-backlog.md)) gets `veryfast`
   instead, for that whole item, with the `startup` reason in place of
   `effort`, so the plan always names the preset in use. The builder still
   adds zero-latency tuning where it does today, beside the preset.

Filler and stand-ins have no facts. Filler takes the canvas and frame rate of
`previous`, with the `previous_item` reason, and the ceiling's frame at 30 fps
when it starts a session. A stand-in takes the canvas and frame rate of the
plan it replaces. A black tail belongs to its program's plan. The session
owns this: it keeps each binding's plan and passes the airing item's as
`previous` when it prepares the next one. The worker and kraziBrain never
handle a canvas.

Card text is drawn at one thirtieth of the canvas width, which is today's 64
pixels at 1920. At a fixed 64 pixels, "Programming resumes at 8:00 PM" loses
both ends on a 640x480 canvas.

The plan is logged as `signal_item_planned` with the item's log context,
the canvas, the encoder settings, and the reasons, before
`ffmpeg_process_started`. This is the record spec 0005 shows.

### Argument builder

`buildFfmpegArguments(item, plan, options)` replaces today's constants with
the plan's values: the scale and pad filter from the canvas, `bwdif` when
deinterlacing, `-r`, `-g`, and `-keyint_min` from the frame rate,
`-preset` and `-crf` from the encoder settings, and the black video source
at the canvas size and rate. Everything else in `encodedOutput`, the pixel
format, audio settings, and PIDs, is unchanged. The builder makes no decision; a plan with a canvas it
cannot express is a programming error.

### What does not change

The splice ([ADR 0021](../../../../adrs/0021-continuous-splice-timestamps.md)),
the join point and backlog, the rejoin gate, the stand-in logic, and the
transition loop. The spike ran all of them unchanged across size and
frame-rate changes.

## Data Model Impact

- New table `channel_broadcast_profiles`.
- `CurrentPlayoutResult` gains `broadcastProfile` when an item is current. Playout
  items gain nothing.
- No change to schedule entries or blocks.

## Architecture Boundaries

| Area              | Impact                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------- |
| Schedule          | None.                                                                                       |
| Playout timeline  | None.                                                                                       |
| Channel state     | None.                                                                                       |
| kraziBrain        | None. The server's playout adapter reads the profile.                                       |
| SignalPackager    | Gains kraziMorph and consumes its plan. Owns every encoding decision.                       |
| Provider adapters | None. Plex and the browser receive a stream whose frame size changes at program boundaries. |
| Web app           | The Broadcast tab, the restart dialog, and the wiki's My Channels page.                     |

## Open Questions

None.

Existing channels have no saved profile, so they move to **Match each show**
as their files are rescanned after the upgrade. The release notes say so and
name **Always 1080p** as the way back.

Decided on 2026-12-23: a profile applies from session start to session stop;
**Highest** stays, with a warning.

Recorded on 2026-12-23, from the implementation:

- When an item's facts are known and its pixels are not square, the builder
  squares them with `scale=iw*sar:ih` before the fit, because FFmpeg's fit
  ignores the sample aspect ratio and would keep the stored shape.
- **Picture size** is two selects. The first holds **Match each show, up to**
  and **Always**; the second, labeled **Size**, holds the sizes.
- **Restart channel now…** is held for a disabled channel, with a line saying
  "This channel is disabled, so it is not on the air." It is also held while
  the tab has unsaved changes, with "Apply your changes before restarting."

Decided on 2026-11-07: native frame rate is in. The second spike round
showed 15, 23.976, 29.97, and 30 fps items splicing cleanly for FFmpeg,
mpegts.js, Plex web, and Plex for Android with a one-second GOP at each
rate.

Decided on 2026-11-07: ceilings above 1080p wait for hardware encoding
(spec 0004) and appear only while a hardware encoder is active, so Auto
never makes a channel worse on a machine that cannot keep up.

## Acceptance Criteria

- `planPackaging` is covered by a table of sources: 640x480 progressive,
  720x480 anamorphic 16:9 and 4:3, 1280x720, 1920x1080, 3840x2160 above a
  1080 ceiling, interlaced 1080i, and unknown facts, under each size mode,
  each deinterlace policy, and each narrow-aspect policy, asserting the
  canvas, filters, encoder settings, and the reasons list.
- A plan for unknown facts under default settings produces today's argv, except
  that a process with no preset today now names x264's defaults, `-preset
medium`, and every process names `-crf 23`. An unprobed library behaves as
  before.
- Frame rates of 9.99, 10, 60, and 120 fps plan 30, 10, 60, and 60.
- A session started before a profile save packages every later item with its
  original profile.
- The real-FFmpeg integration suite keeps the native-canvas and
  native-frame-rate splice tests from the spike as permanent tests, and adds a deinterlaced interlaced
  fixture and a `fixed` profile crossing items of different sizes.
- Filler, black tail, and stand-in fixtures air on the canvas and at the frame
  rate of the item they belong to or follow, and the longest card message fits
  a 640x480 canvas.
- `GET` and `PUT /channels/:id/broadcast-profile` validate and persist the
  profile; the current playout result carries it; `POST /channels/:id/broadcast-restart`
  stops and the next tune starts with the new profile.
- The Broadcast tab, its words, and the restart dialog match this spec,
  and the wiki's My Channels page documents the tab.
- Logs show `signal_item_planned` with reasons for every item.
