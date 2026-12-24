# Surround Sound

Status: Implemented

## Problem

Every channel carries AAC 48 kHz stereo, fixed in
[`encodedOutput`](../../../../../packages/signal/src/ffmpeg/packaging/arguments/ffmpeg-arguments.ts).
Almost half of a typical library has 5.1 sound, 47% of the owner's sampled
files, and an owner with a receiver hears it folded down to two channels on
every channel, every time.

## Goals

- Let a channel carry 5.1 AAC to Plex when the owner asks for it.
- Keep stereo the default, so nothing changes for anyone who does not ask.
- Keep the browser TV program playing on a surround channel.
- Keep one audio layout per session, so the splice stays as verified.

## Non-goals

- Passing AC-3, E-AC-3, DTS, or TrueHD through unencoded. Browsers cannot
  decode them through Media Source Extensions, so the TV program would go
  silent on that channel.
- 7.1 or object audio.
- Changing the audio layout at a splice. Every item on a surround
  channel is encoded to 5.1, stereo sitcoms included.
- Loudness normalization or dialogue enhancement.
- A promise that it works with every receiver or in Safari. It ships off by
  default and labelled experimental, because neither can be tested here.

## Dependencies And Spec Boundary

Extends the broadcast profile of [spec 0002](0002-broadcast-profile.md)
with one field and kraziMorph's plan with one block. Reads the audio
source facts of [spec 0001](0001-source-facts.md). The session, splice,
and join code are unchanged.

## User-Facing Behavior

The Broadcast tab gains **Sound** after **4:3 shows**:

| Control   | Choices, default first                                                 |
| --------- | ---------------------------------------------------------------------- |
| **Sound** | **Stereo**; **Surround (5.1), experimental**, for Plex and a receiver. |

Help text: "Surround sends 5.1 sound to Plex. Files with stereo sound play
through the front speakers. In the browser, TV plays surround channels
folded down to stereo. This is experimental: if a player has no sound, choose
Stereo." It takes effect the next time the channel starts,
like every profile field.

Media Library details already show the file's channel count from spec
0001, so an owner can see which files will benefit.

## Technical Behavior

### Profile

`channel_broadcast_profiles` gains `sound`: `stereo` or `surround`, default
`stereo`.

### Plan

`PackagingPlan` gains:

```ts
audio: {
  codec: "aac";
  channels: 2 | 6;
  bitrate: "128k" | "384k";
}
```

Under `surround`, every item of the session is encoded to six channels in
the standard `5.1` layout at 384 kbit/s, so the session keeps one audio
layout: a stereo source is placed in the front left and right channels
with the others silent, a mono source in the center, and a 7.1 source
folded to 5.1, all by FFmpeg's channel layout conversion. A
check with FFmpeg 6.1 confirmed that placement for mono and stereo. Under `stereo`, today's two channels at the AAC encoder's default.
The reasons list gains `{ rule: "sound"; layout: "stereo" | "5.1" }`.

### Argument builder

Under `surround`: `-ac 6`, `-af aformat=channel_layouts=5.1` ahead of any
other audio filter, and `-b:a 384k`. The silent sources for filler, black
tails, and stand-ins become `anullsrc=channel_layout=5.1:sample_rate=48000`
so they keep the session's layout. The AAC encoder, sample rate, and PID
are unchanged.

### Browser playback

mpegts.js hands AAC to the browser's decoder, which folds 5.1 down to the
output device. The browser check under Acceptance Criteria
confirms this for Chromium and Firefox.

## Data Model Impact

- `channel_broadcast_profiles.sound`.
- No change elsewhere.

## Architecture Boundaries

| Area              | Impact                                                         |
| ----------------- | -------------------------------------------------------------- |
| Schedule          | None.                                                          |
| Playout timeline  | None.                                                          |
| Channel state     | None.                                                          |
| kraziBrain        | None; the profile passes through as in spec 0002.              |
| SignalPackager    | One more plan block and the matching argv.                     |
| Provider adapters | None. Plex receives a 5.1 AAC track and transcodes per client. |
| Web app           | One control on the Broadcast tab.                              |

## Open Questions

None.

Decided on 2026-12-23: surround ships in 1.1 as experimental, checked only in
the browsers agents can run. The layout follows the channel, never the item.
The surround speakers stay silent for stereo files; owners' reports decide
whether that changes.

## Acceptance Criteria

- `planPackaging` produces the six-channel block under `surround` and the
  stereo block otherwise, with the `sound` reason.
- The argument builder test asserts the surround argv for a program, a
  black tail, filler, and a stand-in, each with the 5.1 silent source.
- The real-FFmpeg integration suite airs a stereo-source item followed by
  a 5.1-source item on a surround channel and decodes six channels through
  both.
- The Broadcast tab shows **Sound** with the words above and the wiki's
  My Channels page documents it.
- A surround channel that splices a stereo-source and a 5.1-source item plays
  for two minutes in the TV program in Chromium and in Firefox with no media
  error and with sound. The result is recorded in the knowledge base. If
  either browser fails, the **Sound** control does not ship.
- The wiki says surround is experimental and that receivers and Safari are
  untested.
