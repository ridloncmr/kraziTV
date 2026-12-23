# Broadcast Profiles Feature

Status: Draft

This feature gives each channel a broadcast profile and adds kraziMorph, the
engine inside SignalPackager that resolves a profile against each playout
item's source facts into a deterministic, explainable packaging plan. Today
every FFmpeg process encodes to one fixed 1080p H.264 layout at x264's
default speed, whatever the source. After this feature, a 480p cartoon airs
at 480p, a 4:3 show keeps its shape, interlaced media is deinterlaced when
kraziTV knows it is interlaced, and an owner with an older server can trade
quality for CPU per channel, all without knowing FFmpeg. Put the channel on
Auto and kraziTV decides; set a ceiling or a hint when it should not.

The workshop that shaped this feature and the spike that verified its central
assumption are recorded in
[the native canvas splice spike](../../../knowledge_base/native-canvas-spike.md).

## Decisions Carried Into The Specs

| Decision                                                                                                                                     | Why                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Configuration is data owned by the server and carried on playout items; the decision engine, kraziMorph, lives in `packages/signal`.         | [ADR 0005](../../../adrs/0005-signal-packager-package-boundary.md) assigns encoding profiles to SignalPackager, and only the session knows what its output currently looks like. kraziBrain keeps deciding what plays, never how it is encoded.   |
| Two configuration layers: a channel broadcast profile and per-item source hints. No collection layer.                                        | A collection is a programming grouping reused across channels with changing membership; interlacing and aspect are facts about a file. A bulk action over a series or collection writes item hints instead.                                       |
| Every item airs at its native canvas: its own frame size, display aspect, and frame rate, scaled down to the channel's ceiling and never up. | Two spike rounds showed size, aspect, and frame rate can change at a splice with no change to the splice, join, or stand-in code, and every tested consumer played on. A 480p item encoded at 480p costs about one sixth of today's 1080p encode. |
| One codec, pixel format, and audio layout per channel: H.264 8-bit with AAC 48 kHz stereo, as today.                                         | Codec and audio-layout changes at a splice are untested and need program-table changes.                                                                                                                                                           |
| Stream copy and remux are out of scope for 1.1.                                                                                              | They fit about 30% of a typical library, are incompatible with black tails and keyframe-exact offsets, and the CPU wins come from size, preset, and hardware encoding first.                                                                      |
| Hardware encoding is one server-wide setting with detection at startup and software fallback decided before a process starts.                | One machine has one GPU. A failed encoder must never reach the stand-in path or a frozen tune.                                                                                                                                                    |
| Every packaging plan carries the reasons for its choices and is logged per item.                                                             | Decisions must be explainable and testable without reading FFmpeg's behavior.                                                                                                                                                                     |

## Related Specs

Each spec owns its purpose, scope, non-goals, policy, open questions,
architecture impact, and acceptance criteria. Spec status appears only in its
own `Status:` line. Implementation tickets live in
`docs/implementation_plan/`.

| Spec                                                                       | Capability                                                                                            |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [0001 — Source Facts](specs/0001-source-facts.md)                          | Probe and store each media item's video and audio facts; show them in Media Library details           |
| [0002 — Broadcast Profile And kraziMorph](specs/0002-broadcast-profile.md) | The channel's broadcast profile, the packaging plan, native canvas, deinterlacing, quality, and speed |
| [0003 — Source Hints](specs/0003-source-hints.md)                          | Owner facts about one file that win over the probe, with apply-to-series and apply-to-collection      |
| [0004 — Hardware Encoding](specs/0004-hardware-encoding.md)                | Server-wide encoder choice, detection, Docker guidance, and software fallback                         |
| [0005 — Broadcast Diagnostics](specs/0005-broadcast-diagnostics.md)        | The airing item's plan and reasons on Live Monitor                                                    |
| [0006 — Surround Sound](specs/0006-surround-sound.md)                      | Carry 5.1 AAC for Plex on channels whose sources have it, once a splice spike says how                |
| [0007 — Subtitles](specs/0007-subtitles.md)                                | Burn in or carry subtitles the file has, within what MPEG-TS, Plex, and the browser player allow      |

## Dependency Shape

```text
0001 source facts -> 0002 profile and kraziMorph -> 0005 diagnostics
                  -> 0003 source hints          -> feeds 0002's plan
0004 hardware encoding -> extends 0002's encoder choice
0006 surround sound    -> extends 0002's audio block
0007 subtitles         -> extends 0001's probe and 0002's filters
```

Source facts are useful on their own, in Media Library, before any profile
exists. kraziMorph reads facts and hints; hints and hardware encoding each
extend one input of its plan without changing its shape.

## Vocabulary

The implementing change adds these to `GLOSSARY.md` under **Broadcast
Profiles**: broadcast profile, kraziMorph, packaging plan, native canvas,
resolution ceiling, source facts, and source hint. "kraziTuner" was
rejected because tune, tuner, and lineup already name Plex concepts.
