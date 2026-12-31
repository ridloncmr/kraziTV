# Break Finder

Break Finder, which the desktop, Start, and its status bar describe as
**Find places for commercials in your shows**, shows how far kraziTV has
got with looking inside your shows and movies for the moments where a
commercial can go. A good moment is one where the picture goes black and the
sound goes quiet together, as it does where a show was made to pause.

You can close Break Finder, or your browser, at any time. The work is done by
kraziTV itself and goes on without them.

## This is not a scan

Scanning your media and finding breaks are two different jobs, and you never
have to repeat one for the other.

|                 | Scanning media                             | Finding breaks                    |
| --------------- | ------------------------------------------ | --------------------------------- |
| What it answers | What files do I have?                      | Where can commercials go in them? |
| How long        | Minutes to an hour or so                   | Hours to days                     |
| Where it shows  | A dialog in [Media Library](Media-Library) | Break Finder                      |

Gregg, in the [tray](The-Desktop#the-tray-and-gregg), says so once, the first
time kraziTV starts looking for breaks by itself: **Looking for breaks in your
shows**. After a media scan, the dialog with its results also says how many of its
files kraziTV will look through next. You don't need to do anything.

The two never run together. While a media scan runs, finding breaks waits for
it and then goes on by itself.

## What the top says

| It says                                                | What it means                                                                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Looking for breaks**                                 | kraziTV is checking files. The bar shows how many are done                                                                                                   |
| **Measuring how loud commercials and other clips are** | kraziTV is working on clips. Shows in line come after them. See [How long it takes](#how-long-it-takes)                                                      |
| **Waiting for a media scan to finish**                 | It goes on once the scan is done                                                                                                                             |
| **Paused**                                             | You paused it. Only files you ask for one at a time are checked until you press **Resume**                                                                   |
| **All caught up**                                      | No show or movie is left to check, and no clip can be measured right now. A file that failed twice is not tried again by itself unless it changes or you ask |
| **Nothing can be checked right now**                   | The files left are waiting for something, which the lines below it say                                                                                       |
| **Nothing to check yet.**                              | No channel has commercials, and nothing was checked. See [Having files checked](#having-files-checked)                                                       |

## Having files checked

kraziTV starts by itself once a channel has something in **Commercials** on its
[Breaks](Breaks#commercials) tab. It checks that channel's shows and movies,
those that air soonest first, and passes over the ones with enough chapter marks
of their own. Shows you add to the channel later are checked too. Channels
without commercials are left alone, and so is the rest of your library.

To have anything else checked, or not wait for commercials, ask for it:

| To check           | Do this                                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Everything         | **Check the whole library…** at the top of Break Finder                                                                                  |
| One media root     | **Find breaks…** in its **…** menu in [Media Library](Media-Library#breaks)                                                              |
| One folder or show | **Find breaks…** in the folder's **…** menu, with **View** set to **Folders** in [Media Library](Media-Library#browsing-by-folder)       |
| One collection     | **Find breaks…** in [Collection Properties](Collections#collection-properties)                                                           |
| Certain files      | Select them in [Media Library](Media-Library#breaks) and press **Find breaks**. All of them are checked, whether or not they were before |

What you ask for goes before what kraziTV chose itself. All but the last ask you
first and say how many files are left to check. Files already checked are not
checked again.

They also leave out shows and movies with enough chapter marks of their own,
because those marks are already used as breaks. To have kraziTV look through
them too, tick **Also check shows and movies that have chapter marks**. The box
says how many files that adds, or "at least" how many while some files' chapter
marks have not been looked for yet. It starts unticked every time.

Only shows and movies are checked, however you ask: commercials and
[other files that are not shows](Media-Library#saying-what-a-folder-holds) are
left out. So are files that the last media scan couldn't find or read. While finding
breaks is paused, the files wait until you press **Resume**.

## Files that wait

Some files wait for something other than their turn, and Break Finder says how
many:

- **Files that couldn't be checked the first time** are tried once more, at
  least an hour later. You don't need to do anything.
- **Files that can't be found or read right now** have been moved or deleted,
  or are on a drive that is unplugged. Plug the drive back in, and kraziTV
  checks them.

While finding breaks is paused, both also wait until you press **Resume**. A
file you [asked for by itself](#asking-for-one-file) doesn't.

If you ask for a file that can't be found or read, its
[**Breaks** window](#correcting-breaks) says so and that the file waits until
it's back. Press **Check now** or **Check again** there to have kraziTV look for
it right away. Otherwise kraziTV looks again by itself: every ten minutes for a
drive it couldn't read, and every hour for a single file that was gone. The
message goes away once the file is found, so you can leave the window open.

If a media scan has run since and didn't find the file or couldn't read it, the
window says **The last media scan couldn't find or read this file** instead.
kraziTV then no longer looks for it by itself, and there is no button to have it
checked. Put the file back, then choose **Scan** on its media root in
[Media Library](Media-Library). The file can be checked after that. If the file
was marked **Missing**, the [daily look](Media-Library#new-files) counts it among
the new files once it is back, but only a media scan brings it back.

### When FFmpeg doesn't work

FFmpeg is the program kraziTV looks through your files with. If Break Finder
says **kraziTV can't use FFmpeg**, no file can be checked. FFmpeg may be
missing, it may be damaged or made for another kind of computer, or
`FFMPEG_PATH` or `FFPROBE_PATH` in your [settings](Settings) may name the wrong
file. The server log says what went wrong. Installing FFmpeg again helps if it is
there but damaged.

This is not your files' fault, so none is marked as failed. They stay in line
under **Up next**, and so does one you asked for. kraziTV tries again every ten
minutes and goes on by itself once FFmpeg works. To have it try right away,
press **Check next** on a file, or **Check now** while paused. The message goes
away a few seconds after FFmpeg starts on a file.

One case looks different. If FFmpeg does run but fails on every file, kraziTV
can't tell that from bad files, and they end up under **Couldn't be checked**.
Install a complete FFmpeg, then press **Try again** on each, or select them all in
[Media Library](Media-Library#breaks) and press **Find breaks**.

The [**Breaks** window](#correcting-breaks) of a file that is waiting says the
same, and its **Check now** or **Check again** also tries right away. While a
media scan runs, nothing is tried until the scan is done.

## The four lists

No file is in two lists at once: each is listed by what is happening to it. Each
tab says how many files its list holds. **Find a file** searches the open list by title
or path.

| Tab                     | What it lists                                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------------- |
| **Checking now**        | The files kraziTV is looking through, and how long each has been going                                |
| **Up next**             | The files in line, in the order they will be checked, and when and on which channel each next airs    |
| **Checked**             | The finished files, newest first, with how many breaks each has and when it was checked               |
| **Couldn't be checked** | The files that failed twice or were replaced since the last media scan, and why they can't be checked |

A file that failed once, or can't be found or read right now, isn't in line. It
joins **Up next** when it can be checked, so don't worry if a file you just saw
fail is in none of the lists for an hour or so. The top of the window counts
these files.

### Finding files in the Checked list

**Show** narrows the **Checked** list:

| Choice                 | What it shows                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Has breaks**         | Files a commercial can go inside                                                                                                                 |
| **None found**         | Files kraziTV looked through without finding a good place                                                                                        |
| **Uses chapter marks** | Files with enough chapter marks of their own. Their marks are the breaks, so kraziTV doesn't check them, and the tab doesn't count them          |
| **Edited by you**      | Files whose breaks you changed. **File changed; check your breaks** means the file was replaced afterward, so your breaks may be in other places |

### Asking for one file

| Button          | Where                                             | What it does                                                                                 |
| --------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Check next**  | **Up next**                                       | Moves the file up in line. While paused, it still waits for **Resume**                       |
| **Check now**   | Files never checked, and **Up next** while paused | Checks the file before those in line                                                         |
| **Check again** | **Checked**                                       | Looks through the file once more. The breaks it has stay until that is done, and if it fails |
| **Try again**   | **Couldn't be checked**                           | Gives a file that failed another try                                                         |

**Check now**, **Check again**, and **Try again** check that one file even while
finding breaks is paused. The rest stay paused. All of them still wait for a
media scan to finish.

kraziTV looks at more places in a movie than in a show, and it knows a movie by
its [match on TMDB](Media-Library#matching-on-tmdb). If a movie was checked before
it was matched, as when you set up TMDB later, kraziTV may have missed some of its
breaks and doesn't check it again by itself. Press **Check again** once it is
matched.

A file that was replaced since the last media scan has no **Try again**, because
kraziTV first has to read the new file. [Scan its folder](Media-Library) and
kraziTV checks it then.

## Correcting breaks

Click a file in any of the four lists to open its **Breaks**. It works on a file
that hasn't been checked yet, too. **Next file** and **Previous file** go
through the list you opened it from, so you can review a whole season in one go.
**Breaks…** in a file's [details in Media Library](Media-Library#breaks) opens it
too.

If you press **Close** or **Next file** while a change is still being saved, the
window waits for it and says so. Press again to leave at once: kraziTV still
tries to save the change, but won't tell you if it can't. If you wait and a
change can't be saved, the window stays on that file and says why. Press again
to go on.

At the top is a picture from the file. Move the slider under the line to look
somewhere else, or press **Play from here** to watch 30 seconds. The line is the
whole file, with a mark for each break.

Below is the list of breaks, each with its time, a picture from just before it
and just after it, and where it came from:

| From        | What it means                                                        |
| ----------- | -------------------------------------------------------------------- |
| **Found**   | kraziTV found a moment where the picture goes black and it is silent |
| **Chapter** | A chapter mark in the file is there                                  |
| **Yours**   | You added it, moved it, or chose to use it                           |

| To do this                         | Do this                                                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Judge a break                      | **Play this break** plays the 5 seconds before it and the 5 after. A bad one cuts someone off                                 |
| Add one where the picture is       | **Add break here**. You can also pause what is playing at the right moment and press it                                       |
| Add one at an exact time           | **Add at time…**, then type a time such as 12:34                                                                              |
| Move one                           | Drag its mark along the line, or click the mark and use the arrow keys. **Change time…** takes an exact time                  |
| Take one out                       | **Remove**. kraziTV never uses that place again unless you add it back                                                        |
| See the places kraziTV wasn't sure | Tick **Show possible breaks**, and press **Use this break** on a good one. It is not used until you do                        |
| Keep the file whole                | Tick **No breaks in this file**                                                                                               |
| Start over                         | **Undo my changes…** goes back to what kraziTV found                                                                          |
| Have kraziTV look again            | **Check again**, or **Check now** on a file never checked. The breaks stay as they are until it is done, and also if it fails |

Your changes always win: a later check never moves a break you set or brings
back one you removed. Breaks closer than a minute apart are too close, so one
you add takes the place of any that kraziTV or a chapter mark put within a
minute of it. If you move yours on to somewhere else, a break it only stood
near comes back.

If the file itself is replaced after you changed its breaks, your changes stay
and it says **File changed; check your breaks**, because the new file may be cut
differently.

## How long it takes

Looking through a whole library can take days, because kraziTV has to go
through each file's sound and parts of its picture. A faster computer finishes
sooner.

Once ten files are done, Break Finder shows how long is left: for everything,
and for the shows that air in the next 24 hours when any of those are still to
be checked. These are rough estimates, not promises. They change as kraziTV
gets through your files, and the work often finishes somewhat sooner than they
say.

Your processor and drives will be busy the whole time. kraziTV checks several
files at once but gives way to everything else on the computer. While anyone
watches a channel it checks only two at a time, to keep the channel playing
smoothly. When someone tunes in, the two files it has been checking longest go
on. The others stop, go back to the front of the line, and start over later,
also one you asked for with **Check now**. Being stopped never counts as a
failed check. A server that someone watches all day takes longer, and the time
left goes up while they do.

kraziTV also listens once to each commercial and other file that is not a show or
movie, and to whatever else is in a channel's [buckets](Breaks), to learn how loud
it is. These go ahead of the shows in line. While kraziTV works on nothing else,
the top says **Measuring how loud commercials and other clips are**, **Checking
now** is at 0, and the bar stands still until the next show starts. Commercials
and other clips are in none of the lists or counts. **Pause** stops this work too.

On Linux, with or without Docker, kraziTV also reads a drive only while nothing
else wants it. A long backup or copy on the same drive therefore all but stops
the work until it ends.

That does not work for files in a network folder, on drives pooled into one
(mergerfs, Unraid's user shares, ZFS), on some other drives, or on macOS and
Windows, Docker Desktop included. A very busy or slow drive could still make a
channel stutter there. If you see that, press **Pause** while you watch.

A file that gets stuck, as when a drive stops answering, is given up only after
its own length plus six hours. Two stuck files can hold up all the others for
that long while someone watches a channel.

## Pausing

Press **Pause** if you need the computer for something else, and **Resume** to
go on. A pause lasts until you press **Resume**, even if kraziTV restarts.
Files that were partway through when you paused start over; finished ones are
kept. You can still have [one file](#asking-for-one-file) checked while the rest
are paused.

If shows on a channel with commercials are still unchecked when you pause, Gregg
says how many: **340 shows haven't been checked for breaks**. Until they are, the
channel may play commercials only between those shows. His **Resume** goes on with
the work, without opening Break Finder.

---

**Next:** [Account Settings](Account-Settings).
