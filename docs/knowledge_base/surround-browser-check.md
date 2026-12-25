# Surround In The Browser

Checked on 2026-12-23 for
[broadcast profiles spec 0006](../specs/features/005-broadcast-profiles/specs/0006-surround-sound.md),
at commit `b46e5fc`. A short version for Chromium stays in
`apps/web/integration/tv.browser.ts`.

## Question

Does the TV program play a surround channel, 5.1 AAC through mpegts.js, for
two minutes with sound and no media error, across a splice from a stereo file
to a 5.1 file, in Chromium and in Firefox?

## Findings

| Browser                                                  | Stereo control | Surround |
| -------------------------------------------------------- | -------------- | -------- |
| Chromium 153.0.8010.12, Playwright's headless build 1243 | Pass           | **Pass** |
| Firefox 155.0, Playwright's build 1543 (20260902122356)  | Pass           | **Pass** |

Every run ended without a media error or a TV message:

| Run, in each browser                               | Length | What the meter read                                                                                                                                       |
| -------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stereo channel                                     | 80 s   | Two channels decoded. Never quieter than -19 dB.                                                                                                          |
| Surround channel, same picture size                | 125 s  | Six channels decoded. Folded to stereo, never quieter than -19 dB, the splice at 64.4 s included. The clock never stopped.                                |
| Surround channel, 640x480 to 854x480 at the splice | 125 s  | The same, except one silent reading, 40 ms apart, where TV seeks past the hole in the picture ([ADR 0021](../adrs/0021-continuous-splice-timestamps.md)). |
| Surround channel without the meter                 | 125 s  | Clock and picture ran throughout; the sound itself was not measured.                                                                                      |

- **Channels**: both browsers decode all six. During the stereo file only
  front left and front right carried sound. From the splice on, each of the six
  carried its own speaker's tone, in the right place.
- **Fold to stereo**: front left, center, and back left were heard on the
  left; front right, center, and back right on the right. The low-frequency
  channel is dropped, which the Web Audio rules for 5.1 to stereo say too.

## Method

- **Recordings**: production's channel stream manager and FFmpeg packager
  (FFmpeg 6.1.1-3ubuntu5) aired a 65 s stereo AAC file, then an AC-3 5.1 file,
  at 23.976 fps, and one viewer was recorded for 142 s. Every tone was
  different: 500 Hz front left, 700 front right, 900 center, 60 low-frequency,
  1100 back left, 1300 back right.
- **Playback**: TV in the built web app, with mpegts.js 1.8.2, read each
  recording over HTTP: the ten-second join backlog at once, the rest at the
  pace it was recorded. Both browsers played at the same time, headless, with
  fresh profiles.
- **Sound**: a Web Audio `MediaElementAudioSourceNode` on TV's video element
  fed one analyser for each decoded channel and two for the fold to stereo,
  read about every 40 ms. An `AudioWorkletNode` reported how many channels
  arrived.
- **Committed fixture**: `surround-splice.mpegts` is 1.4 s of such a broadcast
  at 160x90 with a still picture, cut from the last keyframe before the splice.

## Changes Of Picture Size In Firefox

A separate look, not part of the surround result: TV's way past a hole in the
picture was first tested only in Chromium. Both browsers played the same 36
recorded cuts from 854x480 to 640x480, on stereo channels, from about three
seconds before each cut to at least two seconds after it.

| Browser  | Froze or showed an error | Cuts with a hole | Longest one picture stayed |
| -------- | ------------------------ | ---------------- | -------------------------- |
| Chromium | 0 of 36                  | 19               | 0.38 s                     |
| Firefox  | 0 of 36                  | 15               | 0.22 s                     |

In 3 of the 36, Firefox reported one picture of the new program up to half a
second early, then the old program's last pictures, then the new program.
Nobody watched for whether that is visible. Chromium did not do it.

## Sources

- Web Audio API, [channel up-mixing and down-mixing](https://www.w3.org/TR/webaudio/#channel-up-mixing-and-down-mixing).
- mpegts.js 1.8.2, `src/io/io-controller.js`: it holds up to 64 KB of a live
  stream until more arrives. A short recording whose connection stays open and
  silent may therefore never start; end the response or keep sending.

## Implications For kraziTV

- Surround passed in both browsers, so spec 0006 lets **Sound** ship.
- TV needs no change for a surround channel.

## Open Questions

- The level was read inside the browser. What leaves a real sound card, with
  stereo or 5.1 speakers, was not measured.
- Safari, Plex clients, and receivers are untested. So are the desktop builds
  of Chrome and Firefox: Firefox decodes H.264 and AAC with the system's
  libraries on Linux, here FFmpeg's libavcodec 60, and another machine's may
  differ.
