# Hardware Encoding

Status: Implemented

## Problem

Every channel encodes with libx264 on the processor. On the reference
machine one 1080p channel at the default effort costs 5.7 processor-seconds
per second of video; a weaker server cannot hold one channel, and a strong
one holds a few. Graphics chips encode H.264 for a fraction of that, and
many servers in the hobby have one. kraziTV cannot use any of them.

## Goals

- Use a hardware encoder when the machine has one, chosen once for the
  whole server and detected rather than configured.
- Support AMD and Intel through VAAPI on Linux and in Docker, and NVIDIA
  through NVENC as experimental.
- When the graphics chip cannot start an item, encode that item in software
  instead of airing the offline card.
- Keep ceiling, quality, interlacing, native canvas, and frame rate
  meaningful on hardware.
- Offer the 1440p and 4K ceilings only when the encoder was measured fast
  enough for them.

## Non-goals

- Quick Sync through `h264_qsv`, since VAAPI already drives Intel chips, and
  Apple's VideoToolbox. Neither can be tested on the hardware at hand.
- Hardware decoding, deinterlacing, or scaling. Filters stay software and
  the frame is uploaded after them.
- Encoders other than H.264. HEVC output would break the browser TV program.
- Choosing an encoder per channel, or using two graphics chips at once.
- AMD AMF on Windows, Vulkan video, or V4L2 on single-board computers.

## Dependencies And Spec Boundary

Extends the `video.encoder` block of kraziMorph's plan in
[spec 0002](0002-broadcast-profile.md). The splice, join, and stand-in code are unchanged. The session
gains one software retry before a stand-in, described under Fallback.

## User-Facing Behavior

Account Settings' **Pick a task...** list gains **Choose video encoder**
after **Set up TMDB**. It opens a task view like the others, with **Save** and
**Cancel**:

```text
Video encoder   (o) Automatic       uses the graphics chip (VAAPI), found on this computer
                ( ) Software only   uses the processor
                [Test encoder]
```

- **Automatic** is the default. Its text names what kraziTV found:
  "uses the graphics chip (VAAPI), found on this computer", "uses the NVIDIA
  graphics card (experimental), found on this computer", or "no graphics chip
  found that can encode, so it uses the processor". When it uses the processor
  for another reason, it says that one:

  | When                                      | Automatic says                                                                     |
  | ----------------------------------------- | ---------------------------------------------------------------------------------- |
  | The chip was turned off after failing     | "the graphics chip kept failing, so it uses the processor until you test it again" |
  | A chip was found, but none keeps up       | "the graphics chip found is too slow, so it uses the processor"                    |
  | The first check has not ended             | "checking for a graphics chip; uses the processor until then"                      |
  | No check has a result and none is running | "uses the processor"                                                               |

- **Software only** forces libx264, for an owner whose hardware encoder
  gives a worse picture than they like.
- A changed choice applies from the next program on each channel, and the
  view says so.
- **Test encoder** runs the startup check again and reports the result, for
  an owner who just passed a device through to Docker.
- The Broadcast tab's size list shows **1440p** and **4K** only when the
  check found the encoder fast enough for that size. A channel saved at one
  of them airs at 1080p while it is unavailable, and the tab keeps showing the
  saved size with "not available now, airing at 1080p".
- With VAAPI active, the Broadcast tab says under **Effort**: "The graphics
  chip is encoding, so Effort only applies when the processor takes over."
- The wiki's Install page gains a hardware encoding section, described under
  Docker below.

## Technical Behavior

### Detection

After the server starts listening, and on **Test encoder**, it tries each
candidate in order and stops at the first that works:

| Candidate    | Device                                                          | Status       |
| ------------ | --------------------------------------------------------------- | ------------ |
| `h264_vaapi` | the first `/dev/dri/renderD*`, by number, whose encode succeeds | supported    |
| `h264_nvenc` | an NVIDIA GPU and driver visible to the process                 | experimental |

VAAPI comes first because it is the one tested. A check encodes a generated
1080p pattern at 30 fps for four seconds of video to `-f null`, bounded to
five seconds. It passes when FFmpeg exits cleanly and encodes at 1.5 times
real time or faster. The active encoder then gets the same check at 1440p
and, if that passes, at 2160p, which sets the largest ceiling offered. A
failure is logged with FFmpeg's last line. Checks run one at a time, and
while one runs, plans use the last known result, or software before the first.
**Test encoder** answers 409 `channels_airing` while any channel has a
worker, because the load would slow the broadcast and skew the result.

The reference machine's RX 480 encodes 1080p30 at 2.8 times real time,
1440p30 at 1.66, and 2160p30 at 0.75, so it offers 1440p and not 4K.

The result lives in memory. `GET /settings/video-encoder` returns
`{ choice, active, maxCeiling, checking, disabledAfterFailure, candidates: [{ name, status, detail }] }`,
and `POST /settings/video-encoder/test` runs the check and returns the same.

### Setting

`server_settings.video_encoder`: `auto` or `software`, default `auto`.
`PUT /settings/video-encoder` saves it. The packager is created with a
`currentEncoder()` option that answers the active encoder and largest
ceiling, and reads it once per plan.

### Plan and argv

`PackagingPlan.video` becomes a union, because each encoder has its own
settings:

```ts
type VideoEncoding =
  | { encoder: "libx264"; preset: string; crf: number }
  | { encoder: "h264_vaapi"; device: string; qp: number }
  | { encoder: "h264_nvenc"; preset: string; cq: number };
```

`planPackaging`'s context gains `encoder`, and the plan the reason
`{ rule: "encoder"; name; because: "hardware" | "software_only" | "none_found" | "retry" | "disabled_after_failure" }`.
A ceiling above `maxCeiling` plans at 1080 with
`{ rule: "ceiling_unavailable"; saved: number }`.

| Encoder    | Quality (Sharper / Normal / Lighter) | Effort (Low / Medium / High / Highest) |
| ---------- | ------------------------------------ | -------------------------------------- |
| libx264    | `-crf` 20 / 23 / 26                  | veryfast / medium / slow / slower      |
| h264_vaapi | `-rc_mode CQP -qp` 18 / 21 / 24      | not used; the driver's default         |
| h264_nvenc | `-rc vbr -b:v 0 -cq` 20 / 23 / 26    | `-preset` p2 / p4 / p6 / p7            |

The VAAPI numbers are the closest single steps to x264's similarity score
across five scenes on the reference machine, one of them animation
([measurements](../../../../knowledge_base/broadcast-profile-measurements.md)).
No number matches every scene: animation needs one or two steps less, and a
dark, grainy scene one or two more.
VAAPI ignores Effort because `-compression_level` means different things to
different drivers: on the RX 480, level 7 was the slowest, not the fastest.
The NVENC numbers are untested starting points.

- **VAAPI** adds `-init_hw_device vaapi=va:<device>` and
  `-filter_hw_device va` before the inputs and ends the filter chain, black
  tail included, with `format=nv12,hwupload`. `-pix_fmt` is omitted, since
  the frames are already on the device. `-noautoscale` stops FFmpeg adding a
  scaler after the upload when a file changes size or pixel format partway,
  which would end the program. FFmpeg 7.1, which the Docker image has, does
  not accept the spelling `-autoscale 0`.
- **NVENC** takes system-memory frames and adds `-no-scenecut 1` and
  `-forced-idr 1`.
- `-sc_threshold` and `-tune zerolatency` are x264's and are omitted for
  both. The GOP stays one second at every rate, so the join backlog's one
  keyframe per second holds. A session's first process keeps its burst and
  has no `startup` reason on hardware, which has no preset to override.
- Filler and stand-ins always use libx264, so the card that covers a failure
  never depends on the graphics chip. A session therefore splices between
  encoders, which the integration suite must cover.

### Fallback

A hardware process that fails before its commit, or a session's first
process that fails before the session is ready, is replaced once by a
software process for the same item, with the plan reason `retry`. Only a
failure of that one brings in a stand-in. This covers an exit with an error,
an exit before usable output, and a missed readiness timeout. A first item
retried this way starts at the same media offset and runs late by the failed
attempt; the next commit still lands on time and cuts its last moments, as
with a stalled item that recovers.

A hardware process that fails after its commit airs its stand-in until the
next item, as any airing item does. Restarting mid-program is not worth its
complexity here.

The session counts evidence against the encoder without reading FFmpeg's
messages: a retry whose software process becomes ready proves the file was
fine. After three such retries in a row across the server, with no hardware
process becoming ready between them, every later plan uses software with
`disabled_after_failure`, and the log records
`signal_hardware_encoder_disabled`. **Test encoder** or a restart clears it.
Three in a row, rather than one, lets a consumer NVIDIA card reach its limit
on simultaneous encodes without losing hardware for the channels already on
it: the extra item simply airs in software.

[ADR 0020](../../../../adrs/0020-failed-item-stand-in.md) says a session never
retries. The implementing change records an ADR that amends it for this one
case, before the code lands.

### Docker

The image adds the VA drivers for AMD and Intel from Debian's packages. It
runs as the `node` user, which cannot open a render node by default, so the
wiki's Install page documents both flags for AMD and Intel:

```sh
--device /dev/dri --group-add "$(stat -c '%g' /dev/dri/renderD128)"
```

For NVIDIA it documents `--gpus all` with the NVIDIA container toolkit and
the `video` driver capability, marked experimental. It ends with how to tell
it worked: the text beside **Automatic**.

## Data Model Impact

- `server_settings.video_encoder`.
- `channel_broadcast_profiles.ceiling` also accepts `1440` and `2160`.

## Architecture Boundaries

| Area              | Impact                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------- |
| Schedule          | None.                                                                                  |
| Playout timeline  | None.                                                                                  |
| Channel state     | None.                                                                                  |
| kraziBrain        | None.                                                                                  |
| SignalPackager    | Encoder choice in kraziMorph, per-encoder argv, the software retry, the failure count. |
| Provider adapters | None.                                                                                  |
| `apps/server`     | Detection at startup, the setting, the route, the Docker image.                        |
| Web app           | The Account Settings task; the Broadcast tab's size list.                              |

## Open Questions

None.

Decided on 2026-12-23: 1.1 supports VAAPI, tested on AMD, and NVENC as
experimental, because no NVIDIA hardware is available to test it. Intel uses
the VAAPI path and is untested; the wiki says so for both. A 4K ceiling needs
a measured check, not a warning.

Decided on 2026-12-23: **Automatic** says why it uses the processor, in the
words of the table under User-Facing Behavior. A chip turned off after failing
wins over everything else, and the last result stands while a later check
runs, because both stay true until that check ends. A chip whose test timed
out counts as too slow: a test of four seconds of video that outlasts its five
seconds did not keep up, and "no graphics chip found" would send the owner
looking for a missing device.

## Acceptance Criteria

- On the reference machine, detection picks `h264_vaapi` with a largest
  ceiling of 1440. With fake processes, unit tests cover the candidate order,
  a check that is too slow, one that times out, and none found.
- `planPackaging` covers each encoder with its reason, the quality and effort
  table, and a saved ceiling above the largest available.
- The argument builder test asserts the argv for each encoder, including the
  upload step after a black tail, and libx264 for filler and stand-ins.
- With fake processes: a hardware failure before commit airs the item in
  software with no stand-in; so does a first process's; a software failure
  after that airs the stand-in; three retries in a row disable hardware; a
  hardware success between them resets the count; a corrupt file that fails
  both ways never counts.
- `npm run test:vaapi`, a new opt-in suite like `test:ffmpeg`, splices a
  VAAPI item to a software filler to a VAAPI item of another size and frame
  rate. It decodes cleanly with one keyframe per second, and a bogus render
  node airs the item in software. It runs on the reference machine, not CI.
- The Docker image built from the change detects VAAPI on the reference
  machine with the documented flags.
- The Account Settings task and the Broadcast tab match this spec, and the
  wiki's Install page and its page for Account Settings document them.
