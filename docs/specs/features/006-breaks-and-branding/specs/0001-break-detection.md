# Break Detection

Status: Implemented. The 70% accuracy target was missed, and the owner's
verdict on the short video is open.

## Problem

A commercial in the middle of a show only works where the show pauses for one.
Some files carry chapter marks there, and most do not: in a random sample of
150 of the owner's 15 to 60 minute files, 36% had a chapter mark mid-show.
Other schedulers stop at chapter marks, so everything else gets its ads before
and after. Finding the real pauses is why the owner started kraziTV.

## Goals

- Find the natural break points in a show that has no chapter marks.
- Use a file's own chapter marks where it has them, and spend no time on it
  unless the owner asks.
- Trust a point only on good evidence, and leave a show whole without it.
- Measure accuracy before relying on it, for a few minutes of the owner's time.
- Let the owner see, move, add, and remove break points.
- Let the owner have any one file checked again, right away.
- Show that a scan is running, what is done, what is next, and when it will end.
- Check new and changed files without being asked, and no file twice.
- Never slow a catalog scan or a channel that is on the air.

## Non-goals

- Finding or removing commercials already recorded into a file.
- Choosing which break points to use. [Spec 0004](0004-breaks-and-the-clock.md) does.
- Machine learning, speech recognition, or outside services.
- Splitting compilations into clips.
- Noticing new files on disk. The
  [quick look](../../001-mvp/specs/0013-quick-look.md) does that.

## Vocabulary

| Term            | Meaning                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Break point** | An instant inside a media item where a break can go: found by a break scan, read from a chapter, or set by the owner. |
| **Break scan**  | The background job that decodes media to find break points. Never part of a catalog scan.                             |
| **Trusted**     | Good enough to interrupt a show at. Only trusted break points are ever used.                                          |

## What We Measured

Timed on 2026-12-25 on the owner's server (Ryzen 5 1600X, local disks) over 24
random files: ten of 21 to 26 minutes, ten of 41 to 47 minutes, and four
movies. One file ran at a time, at low priority. Black meant 98% of the picture
dark for 0.1 s; silence meant below -45 dB for 0.3 s; the first and last two
minutes were ignored.

| Method                                                              | 22-minute | 44-minute | Movie | Found    |
| ------------------------------------------------------------------- | --------- | --------- | ----- | -------- |
| **Whole file**: decode all picture and sound                        | 45 s      | 148 s     | 273 s | 87       |
| **Sound first**: decode all sound, then the picture around silences | 19 s      | 34 s      | 92 s  | 86 of 87 |
| **Keyframes**: decode only the picture's keyframes                  | 8 s       | 21 s      | 28 s  | 52 of 87 |

"Found" counts moments with black and silence together, against the whole-file
method. **It does not say those moments are good places for a break**; nobody
has checked them by eye yet.

- **Sound first is the method.** It finds the same moments for under a third of
  the time.
- **The evidence is there.** 18 of 20 episodes had at least one such moment,
  and about three on average. One of the other two had black without silence.
- **Neither signal works alone.** Episodes had up to 28 black moments and 282
  silences, but at most 8 of both together.
- **Chapters mean different things in shows and movies.** All 10 chapter marks
  in the four episodes that had any sat at a black moment. In the one movie
  with chapters, 8 of 35 did, and 2 had silence too. Movie chapters
  mark scenes.
- **Real pauses are the deepest silences.** Repeated on 2026-12-26 over the
  same 24 files, with three minutes
  ignored at each end of a show and 15 of a movie. Checking a show's 10 deepest
  silences, and the rest only when fewer than two were black, kept 85 of 89
  moments. The four lost were silences of about half a second, in shows that
  kept at least two others. The estimated picture time for shows fell from 291 s
  to 53 s, and the library from 4.9 days to 3.0, one file at a time. Movies did
  not follow the pattern, so they are always checked in full.
- **Movies need stricter rules.** One gave 20 moments and another none.
- **The next day's programming takes an hour or two.** The method below, run for
  real on 2026-12-26 with six files at once over 12 fresh random episodes,
  took 0.16 s per minute of media once under way, or 0.27 s counting the wait for
  the last file. For the 626 files the owner's 21 channels air in a day, that is
  1.2 to 2.1 hours. The owner's 13,116 files of 15 minutes or more project to
  1 to 2 days, with movies allowed for but not in this sample. The processor
  was 61% idle, so there may be more to gain. So the scan must start with
  what airs soonest, and nobody waits for the rest.

## User-Facing Behavior

### Telling it apart from a scan

An owner who has just scanned their media, then reads "scan" again, thinks they
are being asked to repeat it. So **on screen, "scan" always means reading media
folders in Media Library, and never this job.** "Break scan" is a word for code
and docs only.

|                 | Scanning media                              | Finding breaks                                                                       |
| --------------- | ------------------------------------------- | ------------------------------------------------------------------------------------ |
| What it answers | What files do I have?                       | Where can commercials go in them?                                                    |
| Words           | **Scan**, **Scan new files**, **Scanning…** | **Find breaks**, **Looking for breaks**, **checked**, **Check again**, **Try again** |
| Who starts it   | The owner                                   | kraziTV, once a channel has commercials                                              |
| How long        | Minutes to an hour or so                    | Hours to days                                                                        |
| Where it shows  | A progress dialog in Media Library          | Break Finder, which has its own icon and never uses the scan's animation             |

The owner is told as it happens, in three places:

- **Adding a channel's first commercials** says under the bucket: "kraziTV will
  look for places to put these in this channel's shows. It runs in the
  background." with a **Break Finder** link.
- **A finished media scan** whose files need checking adds to its results:
  "Next, kraziTV will look for commercial breaks in 12 of these files. You don't
  need to do anything."
- **Gregg** says why this is not the scan they already did, as below.

### What gets checked, and when

- A break scan starts by itself when a channel's Commercials bucket first
  holds something, with that channel's shows. It covers movies too.
- Order: what airs soonest, then the rest of the channels with commercials. The
  rest of the library is scanned only when the owner picks **Find breaks** on a
  folder, a show, or a collection, or **Check the whole library** in Break
  Finder.
- **Find breaks** is in a folder's menu in Media Library's
  [folder view](0002-clip-types.md#browsing-by-folder), and in Collection
  Properties for a collection. A show's menu is its series folder's menu.
- **Files with chapter marks are skipped**, shows and movies alike, whenever
  kraziTV starts the work itself. Their marks are used as the breaks, as below.
- **Find breaks** on a folder or collection, and **Check the whole library**, ask
  first, with a tick box that starts unticked: **Also check shows and movies
  that have chapter marks**. It says how many files that adds, and that
  they already have breaks. While some files' chapter marks have not been read
  yet, it says "at least" that many, or, when it knows of none, that kraziTV can't
  say yet how many.
- **Selecting files and picking Find breaks** in Media Library checks exactly
  those files, chapter marks or not, checked before or not. **Check now** in a
  file's **Breaks…** dialog does the same for one.
- **New files join by themselves.** Whenever a catalog scan finishes, a channel's
  shows change, or the server starts, kraziTV looks for files that need checking
  and have not been. A file whose size or modified time changed counts as new.
- A file already checked is never checked again unless it changes or the owner
  picks **Check again**.
- Shows not scanned yet still air, whole or with breaks at their chapter marks.

### Break Finder

A desktop program, also in Start, where the owner watches the scan and reviews
what it found. It never locks a window. Closing it, or the browser, does not
stop the scan.

The top says what is happening:

| State            | Words                                                                             |
| ---------------- | --------------------------------------------------------------------------------- |
| Running          | **Looking for breaks**: 1,204 of 12,455 files checked                             |
| Measuring clips  | **Measuring how loud commercials and other clips are**                            |
| Waiting          | **Waiting for a media scan to finish**                                            |
| Paused           | **Paused**: 11,251 files left                                                     |
| Nothing to do    | **All caught up**: 12,455 files checked, last one today at 3:12 PM                |
| Nothing to check | **Nothing to check yet.** Add commercials to a channel and its shows are checked. |

- Under it, a progress bar and two estimates: **Next 24 hours of shows ready in
  about 50 minutes** and **Everything ready in about 1 day**. Until enough files
  have finished to tell, both read **Working out how long this will take…**.
- **Pause** and **Resume**. A pause lasts through a restart. The files in
  progress start over on resume.
- Measuring clips for loudness goes ahead of the shows in line. The top says so
  while nothing else is worked on, followed by the files checked if any show or
  movie is in line, and **Pause** is there even when none is. Clips are in no list
  or count, and Gregg says nothing of them.
- One standing sentence sets expectations: **This can take days for a large
  library and keeps your processor busy. Faster computers finish sooner, and
  your channels keep playing.**

Below, four tabs, each with a count and a search field:

| Tab                     | Lists                                                                                                                | Each row shows                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| **Checking now**        | The files in progress                                                                                                | Name, and how long it has been going                |
| **Up next**             | Files waiting, in the order they will run                                                                            | Name, and when and where it next airs, if scheduled |
| **Checked**             | Finished files, newest first; filter by **Has breaks**, **None found**, **Uses chapter marks**, or **Edited by you** | Name, number of breaks, and when it was checked     |
| **Couldn't be checked** | Files that failed twice                                                                                              | Name, the reason, and **Try again**                 |

- A file that waits for something other than its turn is not in Up next: one
  that failed once, until its retry is due, and one that is not on the disk or
  whose media root cannot be read. The top says how many there are of each. With
  only such files left, nothing is being checked, and the top reads **Nothing can
  be checked right now**: 12 files checked, in place of **All caught up**, which
  would sound finished while thousands wait on an unplugged drive.
- While FFmpeg does not work, the top reads **Nothing can be checked right now**
  too, unless it is paused. In place of the estimates it says why: **kraziTV
  can't use FFmpeg, the program it checks files with. It may be missing or
  damaged. Files stay in line until it works. The server log says what went
  wrong.** While it waits for a media scan it says only that. Every file keeps its place in Up next, one the owner asked for too.
  It says so no longer once FFmpeg has run on a file for a few seconds.
- **Check next** on an Up next row moves it to the front.
- **Check again** on a Checked row checks that one file again, as below.
- Skipped files are listed under **Uses chapter marks**, where the button reads
  **Check now**. The files-checked counts and time estimates leave them out.
- Opening a Checked row opens its **Breaks…** dialog. **Next file** and
  **Previous file** there step through the list, so reviewing a season does not
  mean reopening the dialog for each episode.

### Gregg

Two [tray reminders](../../004-release-polish/specs/0006-tray-reminders.md) come
after all the others. The first shows once, the first time a scan starts by
itself. The second shows while the scan is paused and shows on a channel with
commercials have not been checked. The quip answers "didn't I just do that?";
the sentence says it plainly too.

- The first counts as shown once its balloon has been in sight, so it offers
  only its action and ✕, and never keeps the tray icon. The balloon then stays
  until the owner closes it, even if the work ends first: nobody may have been
  there to read it. Only pausing closes it, so the second can take its place.
- The first waits until FFmpeg has started on a file, so it is never spent while
  nothing can be checked.
- With more than one channel with commercials, the second says "some channels"
  in place of "channel 12".
- Both open only while no media scan or lookup runs, after which an earlier
  reminder may have something to say.

| Title                                     | Sentence                                                                                                                                                                                    | Quip                                                                | Main action           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------- |
| Looking for breaks in your shows          | Your media is already scanned. Now kraziTV is finding places for commercials inside each show. It runs in the background, can take days for a large library, and keeps your processor busy. | Yes, you already scanned. That was the filing. This is the reading. | **Open Break Finder** |
| 340 shows haven't been checked for breaks | You paused this, not your media scan. Until it finishes, channel 12 may play commercials only between shows.                                                                                | I stopped when you said stop. The pile did not.                     | **Resume**            |

### Seeing and correcting breaks

**Breaks…** in a file's **Media details**, or a row in Break Finder, opens a
window dialog with a preview, a timeline, and the list of break points. It works
on a file that has not been checked yet, so the owner need not wait.

- Each has its time, where it came from (**Found**, **Chapter**, or **Yours**),
  and a picture of the frames either side.
- **Play this break** plays 5 seconds before and 5 after, without the gap, which
  is how a bad one gives itself away.
- **Add break here** adds one at the preview's position. **Add at time…** takes
  a typed time such as 12:34.
- Any point can be dragged, typed over, or removed, including trusted ones and
  chapters. A removed point is never used again. Untrusted ones are hidden
  behind **Show possible breaks**, and one click accepts one.
- **No breaks in this file** keeps it whole for good.
- **Undo my changes** returns to what kraziTV found.
- A point the owner sets within 3 seconds of the file's start or end stays where
  they put it, and its break airs at the nearest instant that works
  ([spec 0004](0004-breaks-and-the-clock.md#where)).
- **Check again** has kraziTV look through this one file again. On a file not
  checked yet it reads **Check now**.

**Check again** puts the file ahead of everything waiting, and it starts as soon
as a place is free. It runs even while Break Finder is paused, and the rest stay
paused. It still waits for a media scan. The dialog shows **Looking for breaks**
until it finishes, then the new results. While FFmpeg does not work it says
**Nothing can be checked right now** and why, in Break Finder's words, and the
button stays usable, since pressing it tries at once. A file that a check did
not find on the disk, or whose media root cannot be read, is treated the same:
the dialog says **This file can't be found or read right now** and that it waits
until it is back. That comes before FFmpeg, which is not tried on it. A waiting
file that the last media scan could not find or read is different: only another
media scan brings it back, and a check of it is refused. The dialog says **The
last media scan couldn't find or read this file**, sends the owner to **Scan**
in Media Library, and has no button for a check. During a media scan it names
neither the drive nor FFmpeg: after a press it says the check starts once no
media scan is running, and opened again it says the file is in line. The old
breaks stay in use until then, and stay if the check fails.

The owner's edits always win. A later scan never changes a point the owner set
or brings back one they moved or removed. A break already found when the owner
puts theirs near it is there again once theirs moves on; one first found there
later counts as the owner's. The exception: if another break within 6 seconds
had already been found, or marked by a chapter, when the owner put theirs there,
one first found there later does come back. If the file itself
changed after the owner edited it, the edits stay, and Break Finder marks the row
**File changed; check your breaks**, since a different cut may have moved them.

Media Library's filter gains **Breaks**: **Has breaks**, **None found**,
**Uses chapter marks**, and **Not checked**. Ticking any of them lists shows and
movies only, since nothing airs inside a clip or an infomercial.

## Technical Behavior

### Skipping files with chapter marks

A show or movie is skipped when it has enough usable chapter marks: one when it
runs under 30 minutes, two when it is longer. A longer file with a single mark often
has only the end of its opening titles marked, which would leave it one break.

- A mark is usable when it is outside the first and last 3 minutes of a
  show, or 15 of a movie, and the file's marks are not evenly spaced.
- Marks within 60 seconds of each other count as one, because they give one
  break.
- A movie's chapters mark scenes, and the end of a scene is a fair place for a
  break even without black. The accuracy test checks that.
- A file cataloged before chapters were stored has them read first, with one
  quick ffprobe run, before anything is decoded.
- A skipped file has no measured loudness, which
  [spec 0004](0004-breaks-and-the-clock.md) allows for.

### Finding candidates

1. The catalog scan reads chapters with its existing ffprobe run. This adds
   no decoding.
2. The break scan decodes the first audio stream once, for silences and the
   file's loudness, which [spec 0004](0004-breaks-and-the-clock.md) uses.
3. It ranks the silences by how long they stay below -60 dB, then by length.
   Silences where a break could never be trusted, near the start and end, are
   dropped.
4. It decodes the picture, shrunk to 320 wide, from 1.5 s before to 1.5 s after
   a silence, looking for black. Overlapping windows are merged. A show gets its
   10 deepest silences checked, and the rest only when fewer than two of those
   were black. A movie gets all of them checked.
5. A file with no sound, or with no candidates, gets one keyframe pass for
   long black moments. Those are stored as possible breaks, never trusted.

A candidate's instant is the middle of the time that is both black and silent,
so the show leaves and returns in the dark.

### Trusting a candidate

| Evidence                              | Shows    | Movies   |
| ------------------------------------- | -------- | -------- |
| Set by the owner                      | Trusted  | Trusted  |
| Silence with 0.5 s of black or more   | Trusted  | Trusted  |
| Silence with shorter black            | Possible | Possible |
| Chapter with black or silence near it | Trusted  | Trusted  |
| Chapter alone                         | Trusted  | Trusted  |
| Black alone                           | Possible | Possible |
| Silence alone                         | Dropped  | Dropped  |

- "Near" is within 3 seconds.
- Black means 98% of the picture is below 5% brightness. FFmpeg's own 10% takes
  a dim room for black.
- Nothing in the first or last 3 minutes of a show is trusted, or 15 minutes
  of a movie.
- [Spec 0004](0004-breaks-and-the-clock.md#where) says which trusted point a
  break uses when several are about equally well placed.
- Of two trusted points within 60 seconds, the one with the longer black wins.
  This is the only way a check can replace a chapter mark: with a better spot
  close by.
- Chapters at even intervals, such as every 5 minutes, were made by a tool. They
  count as no evidence.
  - Two gaps between marks are alike when they are within about 2 seconds of each
    other, because tools move each mark to a nearby frame.
  - Three or more marks are even when all their gaps are alike. They are also
    even when only some are, as long as at least 3 gaps are alike and those are
    more than half of all gaps and cover at least a third of the time from the
    first mark to the last, because a tool may add marks of its own near the
    start or end.
  - Only here, marks within 3 seconds of each other count as one, not 60. With the
    third above, a file that marks each pause twice, or both its ends, does not
    look even.
  - Known limit: a made-up pattern that none of the 6,816 files sampled has can
    still get through, such as a tool marking both ends of each interval more
    than 3 seconds apart. Counting marks within 60 seconds as one would catch
    that pattern, but miss marks a tool wrote every minute.

These numbers are the ones the [accuracy test](#against-chapter-marks) ended
with, rules version 7. The owner's verdict on the short video may still change
them.

### Accuracy

Two tests run before any channel uses found breaks. Neither asks anyone to
watch whole episodes or mark breaks by hand.

**Against chapter marks, with nobody watching.** An opt-in script runs the
detector, with chapters hidden from it, over at least 100 episodes and 20 movies
that have usable marks, from different shows and eras. It then compares the two.

- It should find at least 70% of the episodes' marks, to within 3 seconds. A
  missed one costs only a longer break elsewhere.
- A trusted point on a mark counts as good. One with no mark near it is unknown,
  not wrong, since marks do not cover every good place. An agent looks at the
  frames around a sample of those and reports the clear misses.
- Movies have no target here, because their marks are scene changes and most
  have no black. Their share of trusted points on a mark is recorded.

**One short video.** The script joins 30 numbered clips of about 10 seconds, each
playing across a break point: 22 trusted points with no chapter mark near them,
from shows and movies, and 8 movie chapter marks with no black or silence. The
owner watches it once and names the numbers that felt wrong.

| The owner names       | What it means                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2 or fewer of the 22  | The rules stay.                                                                                                                                         |
| More than 2 of the 22 | The trust rules are tuned again, and a new video follows with clips from files no earlier video or accuracy run used.                                   |
| 1 or none of the 8    | Movies with chapter marks stay skipped.                                                                                                                 |
| More than 1 of the 8  | Movies with chapter marks are checked instead of skipped. [The skip rule](#skipping-files-with-chapter-marks), this spec, and the code change together. |

The video's `key.json` says which clips are the 22 and which the 8. The two
limits are judged apart. `scripts/break-accuracy/make-video.mjs` makes the video,
which is `/home/cmr/Videos/krazitv-break-check/breaks.mp4`. **Watch the video
first**: BRK-007 in the
[plan](../../../../implementation_plan/006-breaks-and-branding/0001-break-detection.md)
gives an agent's opinion of single clips, which should not sway the owner's.

Thirty clips show whether the detector is clearly bad. They do not prove an exact
rate. That is acceptable because unsure points are never used and the owner can
remove a bad one. Shows without chapter marks may also differ from those with
them, which is why most clips should come from files that have none.

When finding more and being right compete, trust fewer points. The chapter mark
test gets three rounds of tuning at most, and the video uses fresh clips each
time. The results are recorded here. The fixture keeps times only, never media.

#### Against chapter marks

**The 70% target was missed.** Run on 2026-12-28 over 110 episodes of 68 shows
and 24 movies from the owner's library, with their marks hidden:

| Rules version | What changed                                       | Episode marks found    | Episodes' trusted points on a mark | Movies' trusted points on a mark |
| ------------- | -------------------------------------------------- | ---------------------- | ---------------------------------- | -------------------------------- |
| 5             | The starting rules                                 | 128 of 548 (23.4%)     | 127 of 173 (73.4%)                 | 10 of 19 (52.6%)                 |
| 6             | A show's black must also last 0.5 s                | 127 of 548 (23.2%)     | 126 of 165 (76.4%)                 | 10 of 19 (52.6%)                 |
| **7, kept**   | Black is under 5% brightness, not FFmpeg's own 10% | **122 of 548 (22.3%)** | **121 of 154 (78.6%)**             | **10 of 17 (58.8%)**             |

- **What limits it is the shows, not the numbers.** Of the 426 missed marks,
  390 (92%) have no black under version 7's limit within 3 s, so no rule about
  that black can find them there. 27 (6%) have black with sound through it, 7
  have black and silence that was not trusted, 1 gave way to a better point
  nearby, and 1 had its fade found a hair over 3 s before it. Counting all 36
  of those would reach 29%.
- **It depends on whether the show was made for commercials.** The two kinds
  are nothing alike, so plan from the table below and not from one average. An
  agent told them apart by the kind of channel that first aired each show,
  after seeing the scores, so the split is approximate. Streaming services and
  public broadcasters count as made without commercials. The recorded run
  names no show, so it alone cannot rebuild the table.

| Episodes of shows    | Files          | Marks found      | Trusted points on a mark | No trusted point |
| -------------------- | -------------- | ---------------- | ------------------------ | ---------------- |
| Made for commercials | 60 (38 shows)  | 115 of 216 (53%) | 114 of 135 (84%)         | 15 (25%)         |
| Made without them    | 50 (30 shows)  | 7 of 332 (2%)    | 7 of 19 (37%)            | 36 (72%)         |
| All                  | 110 (68 shows) | 122 of 548 (22%) | 121 of 154 (79%)         | 51 (46%)         |

Of the 24 movies, 15 (63%) had no trusted point.

- **A trusted point is usually right.** An agent looked at the frames around
  all 40 trusted points with no mark near them, 33 in episodes and 7 in
  movies. Most were real fades between scenes. Three were clear misses, all in
  dark scenes: two in episodes and one in a movie. Two more in episodes were
  unclear.
- **Some points with no mark near them are fades the mark comes after.** 11 of
  the 33 in episodes sit before a mark by an amount that repeats in the same
  file or show: five by 13.6 to 14.5 s, three by 3.3 s, and three by 3.8 to
  6.9 s. Counting them as right, with the one a hair over 3 s early, gives 133
  of 154 points (86%) and 134 of 548 marks (24.5%).
- **Some marks could not all be found.** 86 of the 548 are within 60 seconds of
  an earlier one, and only one trusted point is kept in that time. Thinning
  the marks to one per 60 seconds, as the skip rule does, drops 60 of them and
  gives 121 of 488 (25%).
- **These files all have marks, so they do get breaks.** Files with no marks
  depend on finding them. While choosing clips for the short video, 14 of 32
  such episodes (44%) had no trusted point, about the same as with marks. Movies
  did worse: 13 of 16 (81%) had none, against 63% with marks. Checking stopped
  once there were enough points, and four movies too slow to check were left
  out, so these are rough figures.
- **The fixture**, `scripts/break-accuracy/recorded-run.json`, gives each file
  the version its picture was decoded under. 82 files are under version 7. The
  other 52 are under version 5: none had a moment both black and silent under
  its looser limit, so version 7 cannot give them a trusted point.
- The rules were chosen and measured on the same files, so expect a little
  less on others.

Known limits of version 7:

- **Wrongly flagged files.** A file flagged as full range whose black sits at
  the limited-range level loses every fade, because its black is brighter than
  the 5% limit. Versions 5 and 6 found
  fades to true black in it.
- **Raised black.** Black near luma 32 of 255, as on some tape captures, is
  not counted. Neither is slightly raised black under film grain. Both limits
  were seen on generated clips; how many library files they affect is not
  known.
- **Stopping early.** A show's check stops once two of its deepest silences
  met black of any length. Two too short to trust can therefore end it with
  nothing trusted and the other silences never looked at. Two episodes in the
  run have only such short moments, but the run cannot say whether that is
  why.
- **A movie checked before it was matched.** A file is checked as a show until
  TMDB says it is a movie, so one matched only afterward may have silences never
  looked at. It is not checked again by itself; **Check again** looks at them all.

What could be tried next, none of it built:

- A season's episodes helping each other, as the open question below says.
- Judging black against the file's own darkest level, for the first two known
  limits.
- Stopping early only after two silences whose black is long enough to trust.
- A sudden drop in volume during black, for the shows with sound through their
  fades. It can add only a few points of the share.
- Letting a show with no trusted point use a plain scene change with a long
  silence. It would find more and be wrong more often, so the owner should
  decide after the short video.

### Running

- Several files at once, up to half the processor's threads, at low priority. It
  waits while a catalog scan runs, and slows for a channel on the air rather
  than the reverse.
- **At most two files at once while any channel has a stream worker.** Measured
  on 2026-12-30 with the channel's shows and the files being checked on one hard
  drive, one run of each. At full speed delivery paused for up to 1.9 s, over the
  700 ms ceiling. That points to the drive: with the channel's shows on another
  one, six files at once left no pause over 0.32 s. Three at once still paused
  for 0.8 s. Two got through two thirds as many files as six, and paused for
  0.50 s at most in ten minutes.
- **When a channel starts, the two checks that have run longest go on and the
  others stop**, so the least work is lost. A stopped file counts no try, keeps
  the owner's request, and takes its usual place in the order, ahead of those
  not yet started. Left to finish, the extra checks held the drive for one to
  two minutes, and four of five such tunes paused for 0.7 to 2.6 s.
- **A check reads the drive only while nothing else wants it**, through Linux's
  idle disk priority (`ionice -c 3`). Measuring how loud a clip is does the same.
  Two checks at normal priority were not always quiet enough: with the channel
  and the scan both on 1080p files of 7 to 14 Mbit/s, delivery paused for up to
  1,254 ms. With it, over the same files, six tunes of one channel paused for
  385 ms at most, three of them with one preview made after another, and three
  tunes of two channels for 503 ms. A channel with no scan beside it was measured
  only over BRK-017's own files, not these: 502 ms at most in ten minutes.
- **Known limit: the drive must honor that priority.** Linux's mq-deadline
  scheduler, its default for hard drives, does from kernel 5.14, and so does
  BFQ. The published Docker image needs nothing for it on Linux. These ignore
  it: a drive with no scheduler; a network folder's server; macOS and Windows,
  Docker Desktop there included, whose folders reach the container through a
  file-sharing layer; and pooled drives, since mergerfs and Unraid's user shares
  read in a process of their own and ZFS schedules its own reads. Docker Desktop
  and pools are from how they work, not measured, and kraziTV cannot tell, so
  its log says nothing. There a check runs as it did before, two at once while a
  channel is on the air, and very large files can still pause delivery past
  700 ms. A viewer usually has about ten seconds in hand ([ADR
  0018](../../../../adrs/0018-join-backlog.md)), so only one with little, such as
  the first on a channel that has just started a program, could see it.
- **Known limit: the channel's own FFmpeg can crash.** Three times on 2026-12-30,
  each beside a scan with previews being made, it crashed at the same
  instruction of x264, the last two times on the same episode. The viewer waited
  12 to 14 s each of those two times for the stand-in. It happened before idle
  priority too. The cause is most likely the reference machine's processor, as
  [Crashes on first-generation Ryzen](../../../../knowledge_base/first-generation-ryzen-crashes.md)
  says. Whether the load beside it plays a part is not known.
- **Beside a program that never stops reading, a check hardly gets on**: 0.4 to
  0.8 MB/s against 25 to 38 at normal priority, for the sound pass of one check.
  Its time limit is therefore the file's length plus six hours, so that a night's
  backup fails few files. It can still fail a large one: at that rate the sound
  pass of a two-hour movie at 14 Mbit/s takes 4 to 9 hours, against a limit of 8.
- **Known limit: a check that hangs holds its place until that limit.** Two that
  hang while a channel is on the air hold both places, so nothing else is checked
  for about 6.5 hours with episodes, and each may hang again on its retry, about
  13 hours in all. A viewer tuning in makes it likelier, since the two checks that
  have run longest are the ones that go on. A long backup is far commoner than two
  hung checks, so the limit favors the backup.
- **There is no stored queue.** What is left is worked out from the catalog, the
  schedules, and the finished rows, then sorted by next airtime. New files, lost
  files, and restarts therefore need no special handling. Only the owner's
  requests and the pause are stored.
- Each file is saved as it finishes, with the file's size and modified time and
  the rules' version. An unchanged file is never scanned again
  unless the owner asks.
- When only the trust rules change, trust is worked out again from the stored
  evidence, with no decoding. A change to how black or silence is found, such as
  the black level, changes the evidence itself. It reaches a file already checked
  only through **Check again** or when the file changes.
- **A failed file is tried once more by itself**, at least an hour later, in case
  the cause has passed. Taking longer than a limit based on its length is a
  failure too. After the second failure it is marked **Couldn't be checked**,
  stays playable, and waits for **Try again** or a change to the file.
- A media root that cannot be read is not the file's fault. Its files keep
  waiting and no try is counted. The same goes for a file that is not on the
  disk while its root can be read: it is checked once it is back. A file that is
  there but cannot be read, as when kraziTV lacks permission, is a failed file.
- **FFmpeg or ffprobe that does not work is not the file's fault either**, as when
  it is missing, may not be run, lacks a library, is cut off, empty or built for
  another processor, or the system is out of processes. How it ends does not tell,
  so after a failure kraziTV asks it for its version, and one that has none could
  get through no file. It asks at normal disk priority, since at idle priority a
  busy drive could hold the answer back. An FFmpeg that gives no answer within 30
  seconds counts as one that does not work. ffprobe has only what is left of its
  own time limit to answer, so a late answer there counts a try against the file;
  **Try again** brings back one that used up both. An FFmpeg that says nothing at all about a
  file does not work either. A healthy check runs nothing more. No try is
  counted, nothing is stored, and the file keeps its turn and the owner's request. No more checks
  start; kraziTV tries again every ten minutes, or at once when the owner asks
  for a file, and goes on by itself once FFmpeg works. A file that a working FFmpeg
  cannot get through, or crashes on, is still a failed file.
- **Known limit: an FFmpeg that gives its version but fails on every file**, such as
  a build without the filters a check needs. kraziTV cannot tell that from bad
  files, so they use up their tries and end under **Couldn't be checked**. Once
  FFmpeg is mended, **Try again** brings each back.
- A file that is no longer the one the catalog describes says so as its reason,
  counts no try, and is looked at again every hour without being decoded. It is
  checked once a media scan has read it or the old file is back. The owner's
  request lasts until then.
- A try is counted when it starts, and taken back on a pause, a normal shutdown,
  or a stop for a channel that starts. A file that crashes the server therefore
  cannot do it forever.
- **Time left** is the media minutes remaining, times the seconds each minute
  has recently taken on this machine, divided by the files running at once, but
  never less than the longest file left takes alone, since one file cannot be
  shared. A file part done counts in full. Shows and movies have separate rates,
  since movies take longer. It needs 10 finished files, uses the most recent 100,
  and is shown rounded, never to the second.
- Break Finder polls while its window is visible, as the
  [catalog scan dialog](../../001-mvp/specs/0009-background-catalog-scans.md#polling)
  does.
- **Previews** are made by FFmpeg when asked for, since a browser cannot play
  many library files directly. Nothing is made ahead of time or kept. They keep
  normal disk priority, since the owner waits for them: at idle priority, beside
  a program reading flat out, a half-minute clip took 46 to 57 s, close to its
  60 s limit, against 8 to 10 s. With 90 clips made one after another beside a
  scan, delivery paused for 385 ms at most in three tunes.
- New break points reach entries generated afterward. They never change the
  entry airing.

## Data Model Impact

- `media_break_scans`: one row per item with its state, probed size and
  modified time, rules version, loudness, when it finished, how long it took,
  how many tries it has had, why it failed, the owner's no-breaks choice, and
  the file's size and modified time when the owner last edited its break points.
- `media_break_requests`: items the owner asked to have checked, whether they
  go first, whether they run while paused, and whether they are checked even with
  enough chapter marks. Deleted when the item finishes or turns out to need no
  check.
- One server setting: whether the scan is paused.
- `media_break_candidates`: item, instant, black and silence lengths. This is
  evidence, replaced by each scan.
- `media_break_edits`: item, instant, and whether the owner added or removed it.
- `media_chapters`: item, instant, title, from the catalog scan. Files
  cataloged earlier fill in on their next scan.

Trust is derived from candidates and edits, never stored.

## Architecture Boundaries

| Area              | Impact                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------- |
| Schedule          | None. Spec 0004 reads trusted break points.                                               |
| Playout timeline  | None.                                                                                     |
| Channel state     | None.                                                                                     |
| kraziBrain        | None here. Later receives break points as plain instants and never learns their evidence. |
| SignalPackager    | None. Detection decodes files but is not packaging.                                       |
| Provider adapters | None.                                                                                     |
| `packages/media`  | Owns decoding, candidates, and the trust rules, as it owns interlace detection.           |
| `apps/server`     | Owns the job, its order, estimates, storage, and routes.                                  |
| `apps/web`        | Break Finder and the **Breaks…** dialog.                                                  |

## Open Questions

Carried forward. Nothing built waits for them.

- Can listening get cheaper? It is now most of the scan.
- Can a season's episodes help each other, since breaks fall at similar times?
  70% is out of reach by tuning alone, so it may be worth trying. The owner's
  reply to the [accuracy figures](#against-chapter-marks) decides.

Answered: a sudden drop in volume is not worth adding by itself for shows with
background noise through their fades. The chapter mark test found that noise
behind only 27 of 426 misses.

## Acceptance Criteria

- The detector passes both accuracy tests, and the owner's part is one video of
  about 5 minutes. **Not met.** On 2026-12-28 it found 22.3% of the episodes'
  marks, against a target of 70% ([Accuracy](#against-chapter-marks)). The video
  exists, and the owner's verdict on it is open.
- On a generated fixture with fades to black, dark scenes with sound, and quiet
  scenes with a picture, only the silent fades are trusted.
- A show or movie with enough usable chapter marks is never decoded unless the
  owner asks, by ticking the box, selecting the file, or **Check now**. Its marks
  are used as breaks either way.
- The tick box starts unticked every time.
- Selecting files and picking **Find breaks** checks all of them, including those
  with chapter marks, and a check never drops a chapter break except
  for a better one within 60 seconds.
- A file with evenly spaced chapters gets no trusted point from them.
- A catalog scan decodes nothing new and takes no longer than before.
- Adding the first commercial to a channel starts a scan of that channel's
  shows, soonest to air first.
- Stopping the server mid-scan loses at most the file being scanned.
- **Find breaks** on a folder or show in Media Library, or in Collection
  Properties, checks the files there that have not been checked, skips files with enough
  chapter marks unless the box is ticked, and checks no others.
- **Check again** decodes that one unchanged file ahead of all waiting files,
  even while paused, and starts no other file. If it fails, the earlier breaks
  remain.
- A rescan keeps every point the owner added and none they removed.
- Changing the rules' version updates trust without decoding any file.
- A break scan running at full speed causes no gap in a channel on the air.
  **Met on 2026-12-30** on the reference machine, whose drives honor idle
  priority. `test:break-scan` passed whole, in one run of 24 minutes: ten
  minutes of a channel alone, and ten beside a scan with previews being made.
  In both, every delivery pause after the first five seconds was under 700 ms,
  counting a wait across a program boundary from the boundary; the picture
  was less than 2 s behind the schedule at the end, and no FFmpeg crashed. At
  most two checks were running once the viewer had tuned in. The run did not
  print its exact pauses. The known limits under [Running](#running) still
  stand: on a drive that ignores idle priority very large files can pause
  delivery, and the channel's own FFmpeg can crash, most likely
  [because of the processor](../../../../knowledge_base/first-generation-ryzen-crashes.md).
- A file added to a channel with commercials is checked after the next catalog
  scan with no other action, and no unchanged file is decoded again unless the
  owner asks.
- Break Finder shows the files in progress, waiting in order, finished, and
  failed, and its counts agree with the database.
- After the first 10 files, both estimates show. Against a recorded full run, the
  time left at the halfway mark is within 25% of what it really took.
- A file that fails once is tried again without the owner and can still succeed.
  One that fails twice is not tried again until the owner asks or it changes.
- Files on an unreadable media root use up no tries.
- While FFmpeg is missing or damaged no file uses up a try, Break Finder says why
  nothing is checked, and checking goes on by itself once it can.
- A pause survives a restart, and resuming continues with the remaining files.
- The owner can remove a trusted break, and no later scan brings it back.
- Gregg announces the first automatic scan once. The paused reminder appears
  after the owner pauses, and not while a scan runs.
- No on-screen text about finding breaks uses the word "scan", except to say how
  the two differ or that it is waiting for a media scan.
- Adding a channel's first commercials, and finishing a media scan that leaves
  files to check, each say that kraziTV will look for breaks by itself.
- The wiki has a Break Finder page covering the time and processor use to expect
  and how to correct breaks.
