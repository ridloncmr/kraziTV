# My Channels

My Channels is where you create channels and decide what they play. A
channel is a number, a name, and a lineup of shows. kraziTV takes turns
between the shows around the clock, so you never schedule anything by hand.

![My Channels](images/my-channels.png)

The list shows every channel with what it is airing now and what comes
next. During a break it reads **In a break**, with the show and when it comes
back, or **In a break after** the show once it is over. Double-click a channel, or select it and click **Properties**, to
open its own window. The row menu and the buttons underneath also offer
**Watch**, which opens it in [TV](TV), **Disable**, and **Delete…**.

Disabling a channel stops its broadcast and takes it out of Plex, but keeps
everything you set up. Enable it again and it picks up from now. Deleting
a channel removes its lineup, rules, specials, and what is on its
[Breaks](Breaks) tab for good. Collections and files are never touched.

## Creating a channel

Click **New channel…**. A channel needs a number and a name. Numbers can
have a subchannel, so `5` and `5.1` are both fine, and Plex sorts the guide
by them. The new channel's Properties window opens on its Lineup tab, ready
for shows.

## Channel Properties

Each channel has its own window with seven tabs. **Watch**, beside the
channel's name at the top, opens it in [TV](TV) so you can see what you
just built. It is greyed out while the channel is disabled.

| Tab           | What it holds                                                              |
| ------------- | -------------------------------------------------------------------------- |
| **General**   | The number and name                                                        |
| **Broadcast** | Picture size, quality, and how hard your computer works                    |
| **Lineup**    | The shows the channel takes turns between, and its marathon setting        |
| **Rules**     | Different programming on certain days, dates, or hours. See [Rules](Rules) |
| **Specials**  | Something exact at an exact time. See [Specials](Specials)                 |
| **Breaks**    | What airs around the shows, such as commercials. See [Breaks](Breaks)      |
| **Preview**   | The next turns as kraziTV would play them                                  |

Rules and Preview appear once the lineup has at least one show. You can
change a channel's number or name on General at any time without disturbing
what is airing.

## The Broadcast tab

Broadcast sets how the channel's picture and sound are made. The defaults
suit most channels, so you only need this tab if something looks wrong, your
computer struggles, or you want surround sound.

![The Broadcast tab with its default settings](images/channel-broadcast.png)

- **Picture size**: **Match each show, up to** a size airs each show at its
  own size, shape, and frame rate. A larger show is scaled down to the size
  you choose, **1080p**, **720p**, or **480p**; a smaller one is never
  enlarged, because your TV does that better. The picture can change size
  between shows. If a player misbehaves when it does, choose **Always**,
  which fits every show to one widescreen picture at 30 frames per second.
  **1440p** and **4K** are listed too when kraziTV found a
  [graphics chip](Account-Settings#video-encoder) fast enough for them. If
  that chip later becomes unavailable, a channel saved at one of those sizes
  airs at 1080p, and the tab says so.
- **Picture quality**: **Normal**, **Sharper**, which uses more bandwidth,
  or **Lighter**, which is smaller and a little softer.
- **Effort**: how hard your computer works on the picture. **Low** uses
  about a third of the processor time of **Medium** at 1080p. **High** and
  **Highest** work harder for a better picture, and Highest needs a very
  fast processor; if playback stutters, choose Medium. When someone tunes in
  partway through a program, that first program uses Low so they are not
  kept waiting. While an AMD or Intel graphics chip is encoding, Effort only
  applies when the processor takes over, and the tab says so.
- **Interlacing**: interlaced video from DVDs and old broadcasts shows
  comb-like stripes on movement. **Fix combing when found** fixes the files
  kraziTV knows need it. If you still see stripes, **Always fix** treats
  every file, which softens video that has none. **Leave as is** fixes
  nothing. To correct a few files instead, use their
  [Playback hints](Media-Library#playback-hints).
- **4:3 shows**: **Keep their shape** airs an older, squarer show as it is,
  and your player adds the side bars. **Fit a widescreen picture** draws the
  bars in. It is greyed out under **Always**, which always draws them.
- **Sound**: **Stereo** suits every player. **Surround (5.1)**, for Plex and
  a receiver, sends 5.1 sound to Plex for every show on the channel. Files
  with stereo sound play through the front speakers, and in the browser, TV
  plays the channel folded down to stereo. Surround is **experimental**: it
  has not been tested with receivers or in Safari. If a player has no sound,
  choose Stereo. To see which files have 5.1 sound, look at **Audio** in
  their [Media details](Media-Library).

**OK** or **Apply** saves your changes, and they take effect the next time
the channel starts. A channel starts when someone tunes in and stops a
little while after the last viewer leaves. To use them right away, click
**Restart channel now…**. Viewers are disconnected and have to tune in
again. The button is greyed out until your changes are saved, and while the
channel is disabled.

If a restart fails because the channel would not stop, a yellow notice at
the top of My Channels offers **Retry stopping the broadcast**.

## The Lineup tab

A show is one row in the lineup. It plays one collection or one file.
Each time the show's turn comes around, it plays a set amount, then the
channel moves on to the next show. A show with several collections is a
[wheel](Wheels).

![The Lineup tab](images/channel-lineup.png)

A long show name stops after two lines with **…**; point at it to read the
whole name.

Click **Add shows…**, tick collections, or switch to **Single items** to
pick individual episodes or movies, and click **Next**.

![The Add shows dialog](images/add-shows.png)

Then choose, for each one:

- **Play order**: the order the show goes through its collection. See
  [Play order](Play-Order).
- **Plays at a time**: how much airs each turn, as a number of programs or
  an amount of time. kraziTV suggests three episodes for a series and one
  movie for a movie collection. **Custom…** lets you set any count, any
  number of minutes, or a range.

![The second page of Add shows, where each show's settings are chosen](images/add-shows-settings.png)

Time amounts are targets, not limits: a turn plays whole programs until it
passes the target, and a long movie always airs whole. [How programming
works](How-Programming-Works#what-a-turn-will-not-do) explains why.

![A show's Properties dialog](images/show-properties-general.png)

Each show's own **Properties** dialog has these settings plus a few more:

- A **Name**, if you want one other than the collection's.
- **Allow marathons**: now and then this show gets a longer run. See
  [Marathons](Marathons).
- **Only air when a rule picks it**: keep the show out of the regular
  rotation. See [Rules](Rules).
- A **Contents** tab for changing what the show plays, and an **Up Next**
  tab showing the collection in its play order and the next ten programs
  it will air on this channel.

A collection or file can be in only one show per channel. **Remove…** takes
a show off the lineup; whatever is airing finishes, and the show gets no
new turns.

The order of shows in the lineup does not matter. kraziTV shuffles the
turns each round so no show always follows another. [How programming
works](How-Programming-Works) explains the rotation.

Below the table, **Marathons** sets how often the channel lets a show run
long: **Off**, **Occasional**, **Frequent**, or a custom chance. It stays
greyed out until a show allows marathons.

## Changing a channel on the air

Every change to what a channel plays applies as soon as you save it.
([Broadcast](#the-broadcast-tab) settings wait until the channel next
starts.) Whatever is airing right now
always finishes; kraziTV rebuilds the schedule after it. If a program is
on the air when you save, even during one of its breaks, it asks what to do:

- **Let it finish** is the default and disturbs no one.
- **Stop it now and start the new lineup** cuts the program. Viewers are
  disconnected and have to tune in again.

The same choice is on the Preview tab as **Rebuild the schedule…**, for
when you want a fresh start without changing anything.

## The Preview tab

Preview lists the next ten or so turns in order, with each show, how much
it plays, how long that takes, and when it ends. The end counts any
[breaks](Breaks), as the Program Guide does. A turn already on the air reads
**continues at** the time its next program starts, with what it has left,
such as "1 more episode". When rules are involved it says which rule chose
each turn. A show that cannot air, because its collection is empty or its
files are missing, too short, or [for breaks
only](Collections#collection-properties), is listed as skipped with the reason. When nothing at
all would air, Preview says why instead of showing an empty list. A channel
with no shows yet is told to add shows on the Lineup tab. A channel whose
shows have no media that can air (missing, too short, or for breaks only), or
whose only shows wait for a rule, is pointed at its shows' media and its Lineup and
Rules tabs.

![The Preview tab](images/channel-preview.png)

---

**Next:** [Program Guide](Program-Guide) to see the result, or [How
programming works](How-Programming-Works) to understand it.
