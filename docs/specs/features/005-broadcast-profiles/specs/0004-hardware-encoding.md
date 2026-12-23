# Hardware Encoding

Status: Draft

## Problem

Every channel encodes with libx264 on the processor. On the reference
machine one 1080p channel at the default effort costs 5.7 processor-seconds
per second of video; a weaker server cannot hold one channel, and a strong
one holds a few. Graphics chips encode H.264 for a fraction of that, and
most servers in the hobby have one: Intel and AMD through VAAPI on Linux,
NVIDIA through NVENC, Apple through VideoToolbox. kraziTV cannot use any of
them.

## Goals

- Use a hardware encoder when the machine has one, chosen once for the
  whole server and detected rather than configured.
- Fall back to software before a process starts, never after, so a bad
  driver cannot reach the stand-in path or hold a tune.
- Keep every broadcast-profile choice meaningful on hardware: ceiling,
  quality, effort, interlacing, native canvas, and frame rate.
- Unlock the 1440p and 4K ceilings while a hardware encoder is active.
- Make the Docker setup for each encoder a documented, tested path.

## Non-goals

- Hardware decoding. The decode side stays software; it is a minor share
  of the cost and hardware decoders are pickier about inputs.
- Hardware deinterlacing or scaling. Filters stay software and the frame
  is uploaded after them; a later change may move them.
- Encoders other than H.264. HEVC output would break the browser TV program.
- Choosing an encoder per channel. One machine, one GPU.
- AMD AMF on Windows, Vulkan video, or V4L2 on single-board computers,
  until someone runs kraziTV there.

## Dependencies And Spec Boundary

Extends the `video.encoder` block of kraziMorph's plan in
[spec 0002](0002-broadcast-profile.md). The session, splice, join, and
stand-in code are unchanged; only argv differs.

## User-Facing Behavior

Account Settings gains a **Video encoder** section under **TMDB**:

```text
Video encoder   ( ) Automatic   uses Intel Quick Sync (VAAPI), found on this computer
                ( ) Software only
```

- **Automatic** is the default and names the encoder kraziTV found and
  tested at startup, or reads "no hardware encoder found, using software".
- **Software only** forces libx264, for an owner whose hardware encoder
  gives a worse picture than they like.
- The section ends with a sentence saying the change takes effect the next
  time each channel starts, and a **Test encoder** button that runs the
  startup check again and reports the result, for an owner who just passed
  a device through to Docker.
- The Broadcast tab's size list shows **1440p** and **4K** only while a
  hardware encoder is active; a channel saved at 4K whose encoder later
  disappears airs at 1080p and Live Monitor says why
  ([spec 0005](0005-broadcast-diagnostics.md)).
- The wiki's Install page gains a hardware encoding section: the Docker
  device flags per vendor, the image's drivers, and how to tell it worked.

## Technical Behavior

### Detection

At startup, and on **Test encoder**, the server tries each candidate the
FFmpeg build lists, in this order, with a one-second encode of a generated
frame to `-f null`, bounded to five seconds each:

| Candidate           | Needs                                                |
| ------------------- | ---------------------------------------------------- |
| `h264_videotoolbox` | macOS                                                |
| `h264_nvenc`        | an NVIDIA GPU and driver visible to the process      |
| `h264_vaapi`        | a render node, `/dev/dri/renderD*`, with a VA driver |
| `h264_qsv`          | the same render node and Intel's media SDK           |

The first that succeeds is the active hardware encoder; failures are logged
with FFmpeg's last line. The result lives in memory with the settings, and
`GET /settings/video-encoder` returns `{ choice, active, candidates: [{ name, status, detail }] }`.

### Setting

`server_settings.video_encoder`: `auto` or `software`. `PUT /settings/video-encoder`
saves it; the next worker start reads it.

### Plan and argv

`PackagingPlan.video.encoder` becomes `"libx264" | "h264_vaapi" | "h264_nvenc" | "h264_qsv" | "h264_videotoolbox"`,
chosen by kraziMorph from the active encoder, with the reason
`{ rule: "encoder"; name; because: "hardware" | "software_only" | "none_found" | "disabled_after_failure" }`.
Quality and effort map per encoder so the Broadcast tab keeps its meaning:

| Encoder           | Quality (Sharper / Normal / Lighter) | Effort (Low / Medium / High / Highest)        |
| ----------------- | ------------------------------------ | --------------------------------------------- |
| libx264           | CRF 20 / 23 / 26                     | veryfast / medium / slow / slower             |
| h264_vaapi        | `-rc_mode CQP -qp` 20 / 24 / 28      | `-compression_level` 7 / 4 / 2 / 1            |
| h264_nvenc        | `-rc vbr -cq` 20 / 24 / 28           | `-preset` p2 / p4 / p6 / p7                   |
| h264_qsv          | `-global_quality` 20 / 24 / 28       | `-preset` veryfast / medium / slow / veryslow |
| h264_videotoolbox | `-q:v` 65 / 55 / 45                  | none; `-realtime 1` for the first process     |

The frame leaves the software filter chain through `format=nv12,hwupload`
for VAAPI and QSV with the device opened by `-init_hw_device`; NVENC and
VideoToolbox take system-memory frames. GOP, keyframe interval, pixel
format, and the MPEG-TS settings are unchanged, so the join backlog's one
keyframe per second holds. The first process of a session keeps its burst;
the low-latency tuning that x264 needs becomes each encoder's equivalent
or nothing, and the spike measures that startup stays inside the lead.

### Fallback

A hardware process that exits before readiness with an encoder or device
error in its last stderr line marks the encoder failed for the server:
that item airs its stand-in as any failed item does ([ADR 0020](../../../../adrs/0020-failed-item-stand-in.md)),
every later plan chooses software with the reason `disabled_after_failure`,
Live Monitor and Account Settings say so, and the log records
`signal_hardware_encoder_disabled`. **Test encoder** or a restart clears
it. A process that fails for any other reason leaves the encoder active.

### Docker

The image gains the VA drivers for Intel and AMD; NVIDIA comes from the
container runtime. The install page documents `--device /dev/dri` and
`--gpus all`, and the compose file carries both as commented lines.

## Data Model Impact

- `server_settings.video_encoder`.

## Architecture Boundaries

| Area              | Impact                                                            |
| ----------------- | ----------------------------------------------------------------- |
| Schedule          | None.                                                             |
| Playout timeline  | None.                                                             |
| Channel state     | None.                                                             |
| kraziBrain        | None.                                                             |
| SignalPackager    | Encoder choice in kraziMorph, per-encoder argv, the failure mark. |
| Provider adapters | None.                                                             |
| `apps/server`     | Detection at startup, the setting, the route, the Docker image.   |
| Web app           | The Account Settings section; the Broadcast tab's size list.      |

## Spike Before Acceptance

1. Each encoder's argv through the real session on hardware the owner can
   reach: the reference machine's NVIDIA and Intel render node, and Docker
   with each device passed through.
2. Startup to first usable output for the first process of a session under
   each encoder, against the 3-second prepare lead and the tune budget.
3. Native canvas and frame rate changes at splices under each encoder, with
   the existing clean-decode check.
4. Picture quality at **Normal** per encoder against x264, so the quality
   table above is tuned rather than guessed.

## Open Questions

1. Should the detection prefer VAAPI over NVENC on a machine with both? The
   table above prefers NVENC; the spike's quality comparison decides.
2. Does a 4K ceiling need a check that the active encoder handles 4K in
   real time, or is the owner's choice enough with a warning?

## Acceptance Criteria

- Detection finds the reference machine's encoders, orders them as above,
  and reports failures with FFmpeg's last line.
- `planPackaging` chooses the active encoder with its reason, maps quality
  and effort per the table, and falls back after a marked failure.
- The argument builder test asserts the argv for each encoder, including
  the upload step for VAAPI and QSV.
- A hardware process failing before readiness marks the encoder failed,
  airs the stand-in, and the next item uses software, in a unit test with
  a fake process and in the real-FFmpeg suite with a bogus device.
- The Account Settings section and the Broadcast tab's conditional sizes
  match this spec; the wiki's Install and Account Settings pages document
  them.
