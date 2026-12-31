# Troubleshooting

## The logon screen says to open kraziTV at its own address

kraziTV only accepts changes from the address in `PUBLIC_BASE_URL`. Click
the link the screen offers, or set `PUBLIC_BASE_URL` to the address you
want to use and restart. See [Settings](Settings#the-address).

## A window says "Can't reach kraziTV"

A window reads "Can't reach kraziTV. Check that it is running, then press
Refresh." when kraziTV did not answer the browser: it is stopped, still
starting, or taking too long. The dot in the system tray turns amber at the
same time. Wait a moment for kraziTV to finish starting, then press the
window's **Refresh** button or refresh the page in your browser. If it keeps
saying so, start kraziTV again on its computer
or in Docker (see [Install](Install)) and make sure the address in your
browser is the one in [Settings](Settings#the-address).

## Plex cannot reach kraziTV

Open Plex Setup. A yellow box means kraziTV is only reachable from its own
computer. Add the settings it lists and restart. If there is no box, make
sure the Plex server itself, not just your browser, can reach the tuner
base URL. See [Connect Plex](Connect-Plex).

## A channel says "Nothing is scheduled right now"

The channel has nothing it can play. Open its Properties:

- **Lineup** empty? Add shows.
- **Preview** says a show is skipped? Its collection is empty, or its
  files are missing or [too short](Media-Library#scanning). Check them in
  Media Library. Or its files are all for breaks only, such as commercials:
  the top line of the collection's window says so. See
  [Collections](Collections#collection-properties).
- Every show marked **Rules only** and no rule applies right now? Add a
  regular show, or a rule for now.

## A channel I added is not in Plex

Plex only reads the channel list when asked. See
[Changing channels later](Connect-Plex#changing-channels-later).

## Plex stutters or buffers

Each channel being watched is a full video conversion. Watch fewer channels
at once, lower the channel's **Effort** or **Picture size** on its
[Broadcast tab](My-Channels#the-broadcast-tab), or run kraziTV on a faster
computer. See
[What you need](Install#what-you-need).

## Guide times are hours off

The Program Guide uses your browser's timezone. Rules and the hours in a
channel's breaks use kraziTV's. If they differ, set
`KRAZITV_PROGRAMMING_TIMEZONE`. See [Settings](Settings#the-timezone).

## A scan is slow or looks stuck

A first scan reads every file, which takes a while on a large library or a
slow network share. The progress dialog shows the last file it read. You
can close the window; the scan keeps going.

## A scan finds no video files

When nothing was found, the scan's dialog reads "No video files found."
and lists the extensions kraziTV looks for, such as `.mkv` and `.mp4`, in
the folder and its subfolders.

- Check that the media root is the folder holding your movies or shows, not
  an empty or unrelated one.
- Disc images such as `.iso` and disc folders are not read. Rip them to
  `.mkv` first; [Naming your files](Naming-Your-Files) shows how to name
  the rips.
- With Docker, kraziTV sees only the folders you hand it with `-v`, under
  `/media`. Choose the root there with **Add media root…**, such as
  `/media/movies`. See [Your media folders](Install#your-media-folders).

## TV says "No signal"

Either the channel is off the air, as above, or the browser cannot play
the stream. Try it in Plex, or in a desktop browser.

## Viewers see "Programming offline"

The program's file is missing or could not be played. Find it in Media
Library; **Missing** or **Could not be read** says what is wrong. The
channel moves on at the next program.

If the card shows for only a few seconds between two programs while kraziTV is
saving a very large scan, nothing is wrong with either file. The next program
starts from its beginning once the scan is saved.

If the card shows for a few seconds and then the program starts from its
beginning, its file was slow to open. A disk that goes to sleep or a slow
network share does this.

If the picture stops on its last frame, without sound, for a few seconds before
the card or the next program, the file ends sooner than it should. It may have
been only partly copied. Copy it again, then scan the root.

If the file is fine and plays normally another time, the video converter may
have stopped or crashed partway:

- First check the drive or network share the file is on. If it was
  disconnected, asleep, or very slow for a moment, that can be enough.
- More rarely, the computer's processor is the cause. Some first-generation
  AMD Ryzen processors, such as the Ryzen 5 1600X, make programs crash at
  random when they are busy. Other programs crashing now and then is another
  sign. No kraziTV setting is known to cure it, but kraziTV starts a crashed
  program again each time, so you may see the card for a second or two, or
  nothing at all. If the card stays at the same spot of one program every time,
  its file is the cause: replace it.

See [Off air and other screens](Off-Air).

## The guide shows "Off air"

That is planned time around a [special](Specials) that no whole program
fits into. It is not an error. Move the special earlier, or let it cut in,
to shrink the gap.

## My shows are not matched

- No TMDB key: follow [Set up TMDB](Set-Up-TMDB). Saving the key looks
  your files up; there is no need to scan again.
- **Needs your choice**: click **Review matches** in Media Library and
  answer the questions.
- **Unmatched** or wrong: check the folder names against [Naming your
  files](Naming-Your-Files), fix them, and scan again. Or open the file's
  Details and **Correct details…**.
- **Lookup failed**: open the file's Details. "TMDB could not be reached;
  kraziTV will try again." means TMDB was unreachable: use **Look up on
  TMDB** on the root. "TMDB rejected the key. Check it in Account
  Settings." means TMDB no longer accepts your key: paste a new one in
  [Set up TMDB](Set-Up-TMDB#changing-or-removing-the-key), which looks up
  the failed files again on its own. The same sentence shows when choosing a match
  fails. Under **Refresh error** on a matched file it means a background
  refresh failed: the match stays, and kraziTV tries again on its own every
  hour and after every scan. The error clears once a refresh succeeds: when
  TMDB can be reached again, or, if TMDB rejected the key, once you paste a
  new one in [Set up TMDB](Set-Up-TMDB#changing-or-removing-the-key).

## Rules fire at the wrong hour

The programming timezone is wrong, usually because kraziTV runs in Docker
on UTC. The hours on a channel's [Breaks](Breaks#hours) tab are off by the
same amount. Set `KRAZITV_PROGRAMMING_TIMEZONE`. See
[Settings](Settings#the-timezone).

## I forgot my password

Run the reset command on the kraziTV computer. See [Account
Settings](Account-Settings#if-you-forget-it).

## A collection cannot be deleted

A channel plays it, or a special uses it. Remove it from the channel's
lineup, or cancel the special, first.

## A message says to check the kraziTV log

kraziTV hit a problem it could not recover from, and its log says what. With
Docker, run `docker logs krazitv` (the name [Install](Install#with-docker)
gives the container). From source, the log is the terminal running
`npm start --workspace @krazitv/server`.

## Something else

[Open an issue](https://github.com/ridloncmr/kraziTV/issues) with what you
did, what you expected, and what happened.
