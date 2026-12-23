# Broadcast Profile Measurements

Short measurements taken on 2026-12-23 while refining the
[broadcast profile specs](../specs/features/005-broadcast-profiles/README.md).
Each is a single run of a few seconds, enough to choose a design and not a
benchmark.

Reference machine: AMD Ryzen 5 1600X, 12 threads, AMD Radeon RX 480, Ubuntu,
FFmpeg 6.1.1-3ubuntu5. It has no NVIDIA or Intel graphics.

## x264 effort at 1080p

Twelve seconds of a 1080p H.264 film at 23.976 fps, CRF 23, one encode at a
time.

| Preset   | Speed, times real time |
| -------- | ---------------------- |
| `medium` | 2.57                   |
| `slow`   | 2.04                   |
| `slower` | 1.11                   |

## VAAPI on the RX 480

Generated pattern, `-rc_mode CQP -qp 24`, driver-default compression level
unless named.

| Encode                                  | Speed, times real time |
| --------------------------------------- | ---------------------- |
| 1080p at 30 fps                         | 2.81                   |
| 1080p at 30 fps, `-compression_level 1` | 2.21                   |
| 1080p at 30 fps, `-compression_level 7` | 1.23                   |
| 1440p at 24 and 30 fps                  | 1.97 and 1.66          |
| 2160p at 24 and 30 fps                  | 0.93 and 0.75          |

- 640x480 at 15 fps, 854x480 at 29.97, 1920x802 at 23.976, and 2160p at 24
  each came out at their exact size and rate with one keyframe per second.
- Under `-re`, the first 100 KB arrived after 0.19 s, against 1.7 s for x264
  without zero-latency tuning.
- A render node that does not exist made FFmpeg exit in under 0.1 s.

## VAAPI quality against x264

Six seconds of one 1080p film scene, compared with the source by SSIM.

| x264      | SSIM   | kbit/s | VAAPI | SSIM   | kbit/s |
| --------- | ------ | ------ | ----- | ------ | ------ |
| `-crf 20` | 0.9867 | 4485   | qp 18 | 0.9874 | 7399   |
|           |        |        | qp 20 | 0.9860 | 5180   |
| `-crf 23` | 0.9843 | 2718   | qp 22 | 0.9847 | 3731   |
|           |        |        | qp 24 | 0.9829 | 2564   |
| `-crf 26` | 0.9820 | 1667   | qp 26 | 0.9808 | 1903   |
|           |        |        | qp 28 | 0.9785 | 1488   |

Interpolating gives 19, 22, and 25 for CRF 20, 23, and 26, at a higher
bitrate for the same score.

## Text subtitle filter startup

Time to one frame, seeking ten minutes in, with `-vf subtitles=<file>` on
Matroska files on local disks.

| File size | Time to first frame                        |
| --------- | ------------------------------------------ |
| 1.8 GB    | 8.3 s                                      |
| 5.5 GB    | none within the 50 s limit; it was stopped |

## Card text and channel layout

- "Programming resumes at 8:00 PM" at 64 pixels loses both ends on a 640x480
  frame.
- Converting to 5.1 with `aformat`, a mono source lands in the center channel
  alone and a stereo source in the front left and right alone.
