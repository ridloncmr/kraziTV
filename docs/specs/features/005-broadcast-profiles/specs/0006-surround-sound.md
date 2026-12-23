# Surround Sound

Status: Draft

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
- Changing the audio layout at a splice. Whether a stereo sitcom may be
  followed by a 5.1 movie on the same signal without re-encoding the
  sitcom to 5.1 is the open question below and needs a spike.
- Loudness normalization or dialogue enhancement.

## Dependencies And Spec Boundary

Extends the broadcast profile of [spec 0002](0002-broadcast-profile.md)
with one field and kraziMorph's plan with one block. Reads the audio
source facts of [spec 0001](0001-source-facts.md). The session, splice,
and join code are unchanged.

## User-Facing Behavior

The Broadcast tab gains **Sound** after **4:3 shows**:

| Control   | Choices, default first                                                               |
| --------- | ------------------------------------------------------------------------------------ |
| **Sound** | **Stereo**; **Surround (5.1)**, for Plex and a receiver; stereo files play up front. |

Help text: "Surround sends 5.1 sound to Plex. Files with stereo sound play
through the front speakers. In the browser, TV plays surround channels
folded down to stereo." It takes effect the next time the channel starts,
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
folded to 5.1, all by FFmpeg's channel layout conversion with no level
change. Under `stereo`, today's two channels at the AAC encoder's default.
The reasons list gains `{ rule: "sound"; layout: "stereo" | "5.1" }`.

### Argument builder

Under `surround`: `-ac 6`, `-af aformat=channel_layouts=5.1` ahead of any
other audio filter, and `-b:a 384k`. The silent sources for filler, black
tails, and stand-ins become `anullsrc=channel_layout=5.1:sample_rate=48000`
so they keep the session's layout. The AAC encoder, sample rate, and PID
are unchanged.

### Browser playback

mpegts.js hands AAC to the browser's decoder, which folds 5.1 down to the
output device. The spike below confirms this per browser before this spec
is accepted.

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

## Spike Before Acceptance

1. A 5.1 AAC channel through mpegts.js in Chromium, Firefox, and Safari:
   plays, folds down, no error.
2. The same channel through Plex to a client with a receiver: 5.1 arrives,
   and Plex's own transcode to a stereo client still works.
3. A session that splices stereo-source and 5.1-source items, both encoded
   to 5.1, decodes cleanly and plays on every consumer above.
4. Optionally, a session whose layout changes at a splice, stereo to 5.1,
   to learn whether the non-goal above could be lifted.

## Open Questions

1. Should the layout follow each item instead of the channel? Only if
   spike item 4 passes everywhere, and even then the browser's decoder
   re-initialization is the risk.
2. Does a stereo source upmixed to 5.1 sound right on a receiver, or do
   some receivers apply surround processing to the silent channels? If
   so, the upmix may need the front channels duplicated to the surrounds
   at a lower level.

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
- The spike items above are recorded in the knowledge base before the
  status moves to Accepted.
