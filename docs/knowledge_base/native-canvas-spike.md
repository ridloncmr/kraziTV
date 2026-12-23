# Native Canvas Splice Spike

Evidence gathered on 2026-11-06 and 2026-11-07, in two rounds, for the 1.1 broadcast-profile
feature (working name kraziMorph) on branch `spike/krazimorph`. The spike
code stays on that branch and never ships; this note keeps its results. The
permanent tests are in `packages/signal/integration/native-canvas.test.ts`.

## Question

Can a signal session splice between playout items encoded at their own frame
size and aspect ratio, same H.264 codec and AAC stereo audio, with every
consumer playing on? Today every FFmpeg process of a session encodes to one
1920x1080 padded canvas, which is what makes splices safe
([ADR 0021](../adrs/0021-continuous-splice-timestamps.md),
[ADR 0020](../adrs/0020-failed-item-stand-in.md)). Encoding a 480p source
at 480p would cut its x264 cost and hand the upscale to the player, but only
if the frame size can change at a splice.

## Setup

- Reference machine: AMD Ryzen 5 1600X, 12 threads, Ubuntu, FFmpeg
  6.1.1-3ubuntu5. Plex Media Server 1.43.4.10903 in a host-networked
  container.
- Spike-only production touches, all marked `SPIKE (native canvas)`: the
  argument builder takes a canvas, the packager takes a `canvasFor` hook, and
  `createFfmpegSignalPackager` gains `nativeCanvas`, which probes each
  program's width, height, and sample aspect ratio with a synchronous
  ffprobe and encodes it at its display size in square pixels, capped at
  1080p. The server enables it with `KRAZITV_SPIKE_NATIVE_CANVAS=1`. The
  splice, join, and stand-in code were not changed.
- Fixtures: generated test patterns with distinct tones and burned-in labels
  at 640x480 4:3 15 fps, 1920x1080 30 fps, 720x480 anamorphic 32:27 (16:9
  DVD) 29.97 fps, and 1280x720 24 fps.

## Results

| Leg                                                          | Result                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real-FFmpeg integration test (`native-canvas.test.ts`)       | 640x480 to 1920x1080 to 854x480 across two prepared boundaries. `expectCleanDecode` passed, no backward PTS in ffprobe's frame list, no silence at either splice, longest delivery gap around each boundary under 700 ms. The anamorphic DVD fixture came out at 854x480, so sample-aspect handling is right.          |
| TV desktop program, mpegts.js 1.8.2, headless Chromium       | 150 s, five size and aspect changes, zero stall seconds, no media error. mpegts.js logged 170 to 320 ms audio gaps at each splice and filled them with silence; the same warnings appear with the fixed 1080p canvas, so they are existing splice behavior ([ADR 0021](../adrs/0021-continuous-splice-timestamps.md)). |
| Plex web and Plex for Android, second kraziTV tuner on :3200 | The owner watched channel 77 rotate every 30 s through 15 splices on both clients and reported everything looking good. Server log: each prepared process ready about 1 s after start, committed 3 s before its boundary, no warning or error.                                                                         |

The capture from the integration test is a plain MPEG-TS file; the frame
sizes change inside one program with one PMT, since the stream type stays
H.264.

Not covered: Plex clients other than web and Android, Safari, codec or audio
layout changes at a splice, and frame-rate changes beyond what `-r 30` hides.
A PMT stream-type change needs a version bump FFmpeg's muxer gives through
`-tables_version`; nothing here needed it.

Correction, 2026-12-23: the canvas was the right size, but the picture inside
it was not. FFmpeg's `force_original_aspect_ratio` fit ignores the sample
aspect ratio, so the anamorphic DVD aired as a 720x480 picture between side
bars. The argument builder now makes such pixels square first, and
`picture-shape.test.ts` checks it.

## Round two: native frame rate

The same question for frame rate, asked on 2026-11-07 once the canvas
answer was in. The spike hook grew a `frameRate`: under
`KRAZITV_SPIKE_NATIVE_FPS=1` each program keeps its source's average frame
rate when it is between 10 and 60 fps, with `-r` set to it and the GOP set
to that many frames, so there is still one keyframe per second for the join
backlog ([ADR 0018](../adrs/0018-join-backlog.md)).

| Leg                                                    | Result                                                                                                                                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Real-FFmpeg integration test (`native-fps.test.ts`)    | 640x480 at 15 fps, then 1920x1080 at 29.97, then 1280x720 at 23.976. Clean decode, no backward PTS, no silence, no delivery pause. Decoded frame intervals per segment were exactly 1/15, 1/29.97, and 1/23.976 s. |
| TV desktop program, mpegts.js 1.8.2, headless Chromium | 150 s, five size-and-rate changes across 15, 23.976, 29.97, and 30 fps, no stall after startup, no media error, the same audio-gap warnings as the fixed canvas.                                                   |
| Plex web and Plex for Android                          | 14 splices during the owner's watch, motion on the 15 and 24 fps patterns steady, no freeze or skip reported, no server warning.                                                                                   |

One trap for the analysis, not the stream: decoding a mixed-rate capture
with `-f null` makes FFmpeg's null muxer take the first segment's frame
rate as its time base, so faster segments report "non monotonically
increasing dts" that the stream does not have. `-enc_time_base -1` keeps
the input time base and the report is clean; `expectCleanDecode` callers
with mixed rates must pass it.

## x264 cost by output size and preset

60 s of a real 1080p H.264 movie through the packager's filter chain, CPU
seconds per second of media on the reference machine:

| Size      | veryfast | faster | medium (today's default) |
| --------- | -------- | ------ | ------------------------ |
| 640x480   | 0.59     | 0.72   | 0.93                     |
| 1280x720  | 1.14     | 1.68   | 2.73                     |
| 1920x1080 | 2.15     | 3.45   | 5.68                     |

A 480p item encoded at its own size costs about one sixth of today's 1080p
encode. The preset alone is a 2.6x swing at 1080p. Prepared processes use
x264's default `medium`; only a session's bursting first process sets
`veryfast` ([ADR 0018](../adrs/0018-join-backlog.md)).

## Library facts the decision engine will meet

Random ffprobe sample of 240 of the owner's 14,455 cataloged files:

| Fact                                                        | Share                   |
| ----------------------------------------------------------- | ----------------------- |
| H.264 / HEVC / MPEG-4 part 2 / MPEG-2                       | 53% / 42% / 2.5% / 2.5% |
| 10-bit pixel format                                         | 35%                     |
| 1080p / 720p / 480p or less                                 | 52% / 24% / 23%         |
| `field_order` unknown / progressive / interlaced            | 44% / 55% / 1%          |
| Audio AAC / AC-3 / E-AC-3 / other                           | 60% / 23% / 11% / 6%    |
| 8-bit H.264 up to 1080p with stereo AAC (stream-copy shape) | 30%                     |

A 640x480 XviD AVI the owner found ugly on a large screen was 15 fps and
progressive: the poor picture came from the source, the frame doubling, and
FFmpeg's bicubic upscale, not from interlacing.

## Implications

- Native canvas is viable for the 1.1 scope: same codec, same audio layout,
  frame size, aspect, and frame rate following the source. The splice, join
  backlog, and stand-in code need no change for it, provided the GOP stays
  one second at every rate.
- Stream copy is out of scope for 1.1; it fits 30% of this library and
  brings keyframe-aligned offsets, long GOPs, and PMT changes with it.
- Deinterlacing cannot be decided from metadata alone; `idet` on a short
  sample cost about a second per file here and is a scan-time candidate.
