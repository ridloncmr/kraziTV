# Live Monitor

Live Monitor, which the desktop, Start, and its status bar describe as
**See what each channel is airing right now**, answers one question: what
is this channel doing right now? It shows what is on the air, how far into
it the channel is, when it ends, and what follows, and refreshes every ten
seconds. During a break it keeps the show's name, adds **In a break** and when
the show comes back, or reads **In a break after** that show once it is over.
It leaves out how far into the show the channel is until the break ends.

Live Monitor opens on the channel you chose in it last time, or on your
first enabled channel the first time. Pick another from **Channel** to check
it; the next time you open Live Monitor, it starts there.

![Live Monitor](images/live-monitor.png)

It is the quickest way to check a channel without tuning in. If the channel
is off the air, it says so and suggests where to look. See
[Troubleshooting](Troubleshooting).

## Why the picture looks the way it does

Under **On now**, the **Broadcast** panel shows what kraziTV is doing with
the file on the air:

- **Clip** appears only during a break. It says what kind of clip is on, such
  as **Commercial**, and names its file. The lines below it are then about the
  clip.
- **Source** is the file itself: its frame size and shape, frame rate,
  format, whether it is progressive or interlaced, and its sound. It comes
  from the same scan as the **File** section of
  [Media details](Media-Library), which says more. The off-air card has no
  file, so this line is left out while it airs.
- **Sending** is what viewers get: the picture size and frame rate, whether
  the processor or the graphics chip makes it, and the quality and effort in
  use. An AMD or Intel graphics chip does not use effort, so none is shown.
- **Because** gives the reasons, one sentence for each setting, playback
  hint, or detail of the file that decided something.

The panel only explains. To change what it says, use the place the reason
names:

| The reason mentions                                                     | Change it in                                                                                                       |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Picture size, Picture quality, Effort, Interlacing, 4:3 shows, or Sound | The channel's [Broadcast tab](My-Channels#the-broadcast-tab). Changes take effect the next time the channel starts |
| Something you marked                                                    | The file's [Playback hints](Media-Library#playback-hints)                                                          |
| The graphics chip or the processor                                      | [Account Settings](Account-Settings#video-encoder)                                                                 |
| Unknown details                                                         | **Scan**, on the file's root in [Media Library](Media-Library)                                                     |

A few things you may see:

- **Nothing is being sent; kraziTV encodes only while someone watches.** No
  one is tuned in, so there is nothing to explain. Press **Watch** in My
  Channels, or tune in from Plex, and look again.
- **Low effort**, with **kraziTV starts a channel on Low so it comes on
  quickly.** This is normal for the first program after someone tunes in.
  The next program uses the effort you chose.
- **Showing the Programming offline card.** The program, or a clip in its
  break, could not be played, so viewers see a card until the next one. The reason below it says what
  went wrong, such as a missing file. A few seconds of it between two programs
  is normal while a very large scan is being saved, or when the next program's
  file is slow to open. So is a second or two of it when the video converter
  crashed and kraziTV started the program again.
- **The graphics chip stopped encoding after repeated errors, so the
  processor is doing it.** Channels keep playing. Choose **Test encoder**
  in [Account Settings](Account-Settings#video-encoder) to try the chip
  again.

## If it cannot connect

The status line at the top says whether the browser can reach kraziTV at
all. If Live Monitor cannot load your channels, it leaves out the
**Channel** list and says what went wrong; press **Refresh** to try again.

---

**Next:** [Break Finder](Break-Finder).
