# Media Library

Media Library is where you tell kraziTV where your files are and let it
build a catalog of them. Everything else, collections and channels alike,
draws from that catalog.

![Media Library](images/media-library.png)

## Media roots

A media root is a folder kraziTV scans for video files. You can add as many
as you like: one for everything, or one each for movies, TV, and cartoons.
Overlapping roots catalog the same files twice, so keep them separate.

Click **Add media root…** on the toolbar (or **Add a media root…** in the
empty list) and, in **Folder on the kraziTV server**, type the folder's path
as the kraziTV computer sees it, starting from its root, or use
**Browse…** to find it. In Docker your media is under `/media`, as you set up in
[Install](Install#your-media-folders).
If **Browse…** says "The drive did not answer in time", a network or external
drive is disconnected or still waking up. Check its connection and browse
again, or type the path instead.
After you click **Add root**, kraziTV offers to scan the folder straight
away. A root you choose not to scan keeps a **Scan** button in its row until
you do.

Each root's row shows when it was last scanned and how many of its files
were matched on TMDB, followed by what is still open, such as "12 need your
choice", "312 not looked up", or "3 failed lookups". Commercials, filler, and
other files that are not shows or movies are never matched, so they are left
out of that count; a root that holds nothing else reads "No shows to match". A
line such as "12 new files" under the last scan means files are waiting to be
added; see [New files](#new-files). The row menu holds the rest:

- **Scan** reads the folder again and picks up new, changed, and missing
  files.
- **Scan new files** reads only the files that are new or changed. It is there
  once an enabled root has been scanned.
- **Look up on TMDB** looks up the root's files that were never looked up,
  and asks again about the ones whose lookup failed, in a **Looking up
  files on TMDB** dialog. It needs a TMDB key and is greyed out when the
  root has nothing to look up. Saving a key does the same for every root on
  its own, and Gregg's **Look them up** balloon offers it for files left
  over (see [The desktop](The-Desktop#the-tray-and-gregg)), so you mostly
  need it after TMDB was unreachable.
- **Find breaks…** looks for places for commercials in the root's shows and
  movies. See [Breaks](#breaks).
- **What's in this folder…** says the root holds commercials, filler, or
  something else that is not shows. See
  [Saying what a folder holds](#saying-what-a-folder-holds). A root that holds
  something else shows its type beside its path.
- **Disable** stops scans and background refreshes for that root, and Gregg
  stops mentioning new files there. Its files stay in the catalog.
- **Delete…** removes the root and all of its files from the catalog. The
  files on disk are untouched.

A root's path cannot be edited. To move one, delete it and add the new path.
Shows keep their place where kraziTV knows what the files are (see
[Play order](Play-Order#where-a-show-is-up-to)); others start over. A manual
collection loses the deleted files, so add the new ones to it yourself.
A folder deleted while a channel was still airing from it can be added again
once that program ends; until then the dialog says when.

## Scanning

A scan finds every video file under the root, reads each one to learn how
long it is and what audio and video it has, and looks up the ones TMDB has
not answered yet. A progress dialog
shows each step. You can close the window; the scan keeps running, and
Media Library reattaches to it when you come back.

The first scan of a large root can take a while: about an hour for 11,000
files on one home server. Most of that is watching a few seconds of each file
that does not say whether it is interlaced. Later scans skip that for files
that have not changed.

kraziTV recognizes `.mkv`, `.mp4`, `.m4v`, `.avi`, `.mov`, `.ts`, and
`.webm` files. It skips hidden folders and does not follow folder links.
When a scan finds none, the progress dialog says "No video files found."
and names the extensions kraziTV looks for in the folder and its
subfolders. See [Troubleshooting](Troubleshooting#a-scan-finds-no-video-files).

A scan updates the catalog all at once, at the end. If it fails or you cancel
it, the catalog stays exactly as it was. The files it already read are not
wasted: choose **Scan** again and it picks up where it stopped, even after
kraziTV was closed or crashed partway. Only TMDB lookups start over.

Scanning again is quick. Files already matched, rejected, awaiting your
choice, or corrected are never looked up again, so your matches and
corrections survive every scan. Only files still **Not looked up**,
**Unmatched**, or **Lookup failed** are asked about again. A file that has
disappeared is marked **Missing** and stops airing until it returns. A file
kraziTV cannot open is marked **Could not be read**, and a file shorter than
a second counts as too short; neither airs. A file that moved or was renamed counts as a new
file.

When a scan or **Scan new files** ends, its results may add "Next, kraziTV will
look for commercial breaks in 12 of these files." That is
[a different job](Break-Finder#this-is-not-a-scan), which starts by itself, so you
don't need to scan again or do anything else. The line is left out when no file
needs it, and while you have paused that work in [Break Finder](Break-Finder).

## New files

Once a day, kraziTV looks through each enabled root that has been scanned and
compares what is there with the catalog. It opens no files and changes nothing.
When something is waiting, the root's row says so: "12 new files", or "12 new
or changed files" when some are files you already had that are now different.
The count goes away once the root is scanned, and a file you delete from
kraziTV leaves it at once. Gregg also tells you from the
tray, and his **Scan new files** scans every root with files waiting at once
(see [The desktop](The-Desktop#the-tray-and-gregg)).

Choose **Scan new files** in the root's menu to add them. It works whether or
not a count shows, so you need not wait for the daily look. It marks files that
are gone as **Missing**, as a full scan does.

A file written in the last 15 minutes may still be copying, so the daily look
and **Scan new files** both leave it for later. The progress dialog says how
many it left; try again in a few minutes. If you replaced an episode with a
file of another name, the old one is already **Missing** and the new one is
added on that next try. If there was nothing to add, it says
"No new or changed files were found."

When a folder's drive is disconnected or does not answer, the daily look tries
it again the next day. Its row keeps the last count, and the look never marks
its files as **Missing**. Drives that do not answer can hold up the look at
your other folders until they do.

Use **Scan** instead when:

- something looks wrong and you want every file read again;
- a file marked **Could not be read** should be tried again;
- files show under the **Needs rescan** filter; or
- you want back a file you deleted from kraziTV. **Scan new files** skips it.
  It also skips a new file saved with the same name in the same folder as one
  you deleted, and a full **Scan** picks that up too.

Before kraziTV had the daily look, it kept no record of the files you deleted.
Any that are still on the drive count as new, so **Scan new files** brings them
back. Delete them again and it leaves them out from then on, or move them out of
the folder.

## Matching on TMDB

With a TMDB key set up, kraziTV works out what each file is from its name
and the folders around it, then confirms it on TMDB. [Naming your
files](Naming-Your-Files) shows the layout that matches best. Until a key
is saved, the line at the top of Media Library ends with **Set up TMDB…**,
which opens [Account Settings](Account-Settings) on that task.

The **Match** column says how each file came out:

| Label                                   | Meaning                                                        |
| --------------------------------------- | -------------------------------------------------------------- |
| **Matched**                             | kraziTV knows what it is                                       |
| **Matched; episode not listed on TMDB** | The series matched, but TMDB does not list this episode number |
| **Needs your choice**                   | More than one title fits, so kraziTV would rather ask          |
| **Unmatched**                           | TMDB had nothing that fits                                     |
| **Lookup failed**                       | TMDB could not be reached or rejected your key; Details says   |
| **Rejected**                            | You said the match was wrong                                   |
| **Not looked up**                       | No TMDB key, or not searched yet                               |
| **Extra**                               | Bonus material, such as a featurette, which is never looked up |
| **File changed**                        | The file's length changed since it was matched                 |

A file that is not a show or movie is never matched, so its type stands there
instead: **Commercial**, **Filler**, **Promo**, **Bumper**, **Station ID**, or
**Infomercial**. A movie you matched and then made filler reads **Filler**. It
keeps its match, and its details still show what it was matched to.

kraziTV only matches on its own when exactly one answer makes sense. A show
with two versions, such as a remake, gets **Needs your choice** unless the
folder name includes the year or your seasons fit only one of them. One
choice settles every episode under that show's folder, so a whole series is
one question, not forty.

**Review matches (n)** at the top of the catalog walks you through every
open question, one show or movie at a time. Each step shows the candidates
with their posters and lets you search TMDB for something else.

## Details

**Details…** on any row opens everything kraziTV knows about the file: its
match, title, series, episode, release date, genres, and TMDB's description.
A file marked **Could not be read** says so here under **Why**, and a lookup
or background refresh that failed says whether TMDB could not be reached,
which kraziTV retries on its own, or rejected your key, which you check in
Account Settings; the row itself only names the state.

The **File** section describes the file itself, as the last scan read it:

- **Video**: its frame size, frame rate, format, and whether it is
  progressive or interlaced. **(shown as 854x480)** after the size means the
  file stretches its picture to that size when it plays, as most widescreen
  DVDs do. **(detected)** means the file did not say whether it is
  interlaced, so kraziTV looked at the picture.
- **Audio**: its format, its speakers, such as stereo or 5.1, and its sample
  rate.
- **Length**: how long it runs.

A detail the file does not give is left out, and so is the **Video** or
**Audio** line of a file with no picture or no sound. **Could not be read** on
one of those lines means the file has that track but the scan could not make
out its details. **Rescan to read file details**
means no scan has read these yet; choose **Scan** on the file's root.

![Media details](images/media-details.png)

From here you can:

- **Correct details…** to set the title, series, season, episode, or year
  yourself. Your values win over TMDB's and survive every scan. Leave a
  field empty to go back to TMDB's value.
- **Playback hints…** when the file is wrong about its own picture or
  misbehaves on the air. See [Playback hints](#playback-hints).
- **Breaks…** to see where commercials can go inside the show or movie. See
  [Breaks](#breaks).
- **Choose match…** when the file needs your choice.
- **Reject match** when TMDB got it wrong. Scans will not match it again
  until you **Clear rejection**.
- **Retry lookup** for this file, or **Retry folder lookups** for everything
  in its folder.
- **Map tracks to episodes…** for disc rips with names like `t_00.mkv` or
  `title_t00.mkv`, which kraziTV cannot identify on its own. You pick the series and season,
  and kraziTV lines the tracks up with the episodes.

A commercial, filler, or any other file that is not a show or movie shows its
**Type** at the top of its details in place of its match. **Choose match…**,
**Retry lookup**, and **Map tracks to episodes…** are not there, because
kraziTV never looks these files up, and neither is **Breaks…**, because nothing
plays inside them. **Retry folder lookups** still looks up the
shows and movies beside it.

![Correct details](images/correct-details.png)

Corrections apply to one file and stop it being looked up again. Choosing
a match applies to the whole show folder.

## Breaks

**Breaks…** in a file's details shows the places inside it where a commercial can
go. You can play each one, move it, remove it, or add your own, and have kraziTV
look through the file once more with **Check again**. It works on a file kraziTV
hasn't checked yet, too: press **Check now**.

This is the same window you get by clicking a file in Break Finder, where you can
also go from one episode to the next.
[Correcting breaks](Break-Finder#correcting-breaks) explains everything in it.

To have many files checked:

- Select them and press **Find breaks**, beside **Type…**. kraziTV checks exactly
  those files, even ones it checked before, and clears them from the selection.
- Choose **Find breaks…** in the **…** menu of a media root, or of a folder in
  [**Folders**](#browsing-by-folder), such as one show's. It checks the files in
  it, and in every folder below it, that haven't been checked. It asks first and
  says how many there are.

Only shows and movies are checked. Commercials and
[other files that are not shows](#saying-what-a-folder-holds) are left out,
because nothing plays inside them.

Break Finder shows how far it is, and whether it is paused. While it is, files
you ask for wait until you press **Resume** there.
[Having files checked](Break-Finder#having-files-checked) says which files are
left out.

## Playback hints

Sometimes a file says the wrong thing about itself, or nothing at all: a DVD
rip that never mentions it is interlaced, or an old 4:3 show stored in a
widescreen file with black bars baked into the picture. **Playback hints…**
in a file's details lets you say what is really there.

![Playback hints](images/playback-hints.png)

| Hint              | What to choose                                                                                                                                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Interlacing**   | **Interlaced** when moving edges show thin comb-like lines, **Progressive** when kraziTV treats a clean picture as interlaced. **As detected** leaves it to the scan.                                             |
| **Picture shape** | **4:3 inside black bars** or **16:9 inside black bars** crops the bars off, leaving a centered picture of that shape. **As the file says** crops nothing.                                                         |
| **Play it safe**  | Tick it for a file that misbehaves. It airs in the channel's full 16:9 frame at 30 fps, with no cropping or deinterlacing, and the other two hints are not used. They keep what you chose for when you untick it. |

**Apply to** decides how many files get the hints: **This file**, **Every
episode of** its series, or **Every file in** a collection it belongs to, so
a whole batch of rips is fixed once. Applying to a series or collection
replaces every hint those files already had, and a hint left at its default
is cleared. After **OK**, Media details says how many files now have the
hints.

- A hint wins over what the scan found, on every channel, and survives every
  scan until you set it back to its default.
- The **File** section marks each one, such as **interlaced (your hint)**.
- Hints apply the next time kraziTV starts playing the file. What is on the
  air now does not change.
- A file added to the series or collection later gets no hints until you
  apply them again.

## Tags

Tags are your own labels, such as `Christmas` or `Rainy day`. Add them in
**Correct details…**, separated by commas. Capitalization does not matter;
`christmas` and `Christmas` are the same tag.

Tagging a file does nothing on its own. The point of tags is
[Collections](Collections): an automatic collection built from a tag keeps
every file carrying it, which is how you build a Christmas collection out of
episodes from twenty different shows.

## Finding things

**Find media** searches titles and paths. **Filter…** narrows the list by
match state, type, content, availability, series, franchise, genre, tag, root,
or details such as files you corrected or files in no collection. Tick
**Playback hints by you** under **Details** to see every file with a
[playback hint](#playback-hints).
Filters combine: tick two series to see both, tick a series and **Missing**
to see which of its files are gone.

Two sections sound alike. **Type** is what a file is for: **Show**, which
covers movies too and is what every file starts as, **Commercial**, **Filler**,
**Promo**, **Bumper**, **Station ID**, or **Infomercial**. **Content** is what
kraziTV worked out the file is: **Movie**, **TV episode**, **Extra**, or
**Unidentified**. To see every commercial you have, tick **Commercial** under
**Type**.

Four sections go by the picture and the age of what you have:

| Section          | What to tick                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Picture size** | **4K**, **1080p**, **720p**, or **SD**, by the height of the picture. **SD** is anything under 720 lines, so DVD rips land there. |
| **Shape**        | **Widescreen** if the picture shows at least 1.6 times as wide as it is tall, as a widescreen DVD rip does. **4:3** if not.       |
| **Interlacing**  | **Interlaced** or **Progressive**, whether the file said so or the scan worked it out from the picture.                           |
| **Decade**       | The decades in your library, such as **1990s**, with how many files each has. A release year you corrected decides over TMDB's.   |

For a channel of old cartoons, tick a genre, **4:3**, and **1980s**.

A file kraziTV has not read the picture of yet matches none of the first
three. Tick **Needs rescan** under **Details** to see those files, then run a
full **Scan** of their root. A file with no release year is in no decade.

**Breaks** goes by whether kraziTV knows where commercials can go inside a
file. It lists only shows and movies, since commercials and
[other files that are not shows](#saying-what-a-folder-holds) never have breaks
inside:

| Tick                   | To see files                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Has breaks**         | With at least one good place for commercials, whether kraziTV found it, a chapter mark gave it, or you added it.         |
| **None found**         | That kraziTV checked and have no good place, including those where you removed the only ones.                            |
| **Uses chapter marks** | With enough chapter marks of their own, so kraziTV does not need to check them. Most of these are in **Has breaks** too. |
| **Not checked**        | That kraziTV has not managed to check since they were added or changed, and have too few chapter marks.                  |

**Has breaks** can count more files here than in [Break Finder](Break-Finder),
whose **Has breaks** leaves out files that use their chapter marks, are missing,
or couldn't be checked again. A file that was checked once and only failed later
is under **Couldn't be checked** there, but not under **Not checked** here, since
kraziTV still uses what it found the first time.

## Browsing by folder

**View** above the list switches between **All files**, one list of
everything, and **Folders**, which goes through your media the way it sits on
the drive.

**Folders** starts at your media roots. Click one to see its folders, then its
files, one level at a time. Each folder says how many cataloged files are in it
and in every folder below it, and its type when that is not **Show**. The path above the list shows where
you are; click any part of it to go back to that level.

- **Find media** and **Filter…** look through the open folder and every folder
  below it. Clear both to get the folder back.
- Files you tick stay ticked as you move between folders, so you can gather
  files from several and delete them or set their type together.
- The **…** menu on a folder [looks for breaks](#breaks) in the shows and movies
  below it, and sets [what it holds](#saying-what-a-folder-holds).
- Only folders holding cataloged files are listed. If one is missing, **Scan**
  its root.
- An unplugged drive can still be browsed, because the folders come from the
  catalog and not from the drive.

## Saying what a folder holds

kraziTV takes every file for a show or movie until you say otherwise. If you
keep commercials, bumpers, or other clips, tell it once per folder:

1. Open the **…** menu of a media root, or set **View** to **Folders** and open
   the menu of any folder.
2. Click **What's in this folder…** and pick a type.

| Type            | For                                                       |
| --------------- | --------------------------------------------------------- |
| **Show**        | TV episodes and movies. This is what every file starts as |
| **Commercial**  | Ads for a product                                         |
| **Filler**      | Shorts, gag reels, and anything else that fills time      |
| **Promo**       | Ads for a channel's own programs                          |
| **Bumper**      | Short clips that lead into or out of a program            |
| **Station ID**  | Clips that name the channel                               |
| **Infomercial** | Paid programs, long enough to be a program of their own   |

The type reaches every file in the folder, at every level below it, and files
you scan into it later get it too. The closest folder wins, so `TV Shows` can
be shows while `TV Shows/Weeds/Specials` is filler. A line at the top then says
how many files changed.

For an exception, tick the files and click **Type…** above the list. A
file's own type wins over its folder's, whatever you do to the folder later,
until you pick **Same as folder**. Saving clears the selection, so you can tick
the next batch right away.

- Only shows and movies are looked up on TMDB. A movie you make filler keeps its
  match, so making it a show again needs no new lookup.
- A type goes with the file's or folder's path. Set it again after you rename or
  move something you gave a type, after you delete such a file from kraziTV and
  scan it back, and after you delete a media root and add it again.
- Nothing leaves your collections. A clip that an automatic collection picked up
  by itself is skipped on the air, though; [Collection
  Properties](Collections#collection-properties) says how to air one.

## Reviewing suggestions

In a folder that mixes shows with ads and extras, kraziTV can tell many of them
apart. **Review suggestions (n)…**, beside **Review matches**, lists the files it
thinks are not shows, shortest first, and says why for each group. It never
changes a type by itself.

| Why kraziTV suggests it                                                                      | Suggested type          | Starts   |
| -------------------------------------------------------------------------------------------- | ----------------------- | -------- |
| It is in a folder named for a type, such as `Commercials`, `Ads`, `Bumpers`, or `Station ID` | The type the name means | Ticked   |
| It is an extra, such as a featurette or a deleted scene                                      | **Filler**              | Ticked   |
| It is 3 minutes or shorter, with no episode number and no TMDB match                         | **Commercial**          | Ticked   |
| It is that short, but sits beside a show's episodes                                          | **Commercial**          | Unticked |
| It is a special (season 0), or it is in a show's folder with no episode number               | **Filler**              | Unticked |

Unticked files may be real episodes, such as a Christmas special, so look
before you tick them. A short file whose name could hold an episode number, such
as `E01` or `Part 1`, is not suggested for its length.

1. Clear the tick of every file kraziTV has wrong, and tick any others it has
   right. The box on a group's heading ticks or clears the whole group, even its
   files on other pages, so look through those pages too. The line above the
   buttons says how many ticked files are on other pages.
2. Click **Accept**. The button says how many files it reaches. After an answer
   nothing is ticked, on this page or any other.
3. Tick only the files it has wrong and click **Decline**. Look at the number on
   the button first: declining cannot be undone, and kraziTV never suggests a
   type for those files again.

To decline before you accept anything, clear every other tick first.

Whatever you leave unticked waits for next time, and so do groups on pages you
have not opened. With many files, an answer can take a few seconds.

If the list changes while you are looking at it, because a scan found files or
you answered in another window, kraziTV clears every tick and says so above the
buttons. If you answer before it notices, it settles only the files you ticked
one by one that are still in the list. It leaves alone every group that was
ticked as a whole, by its heading or from the start, even one that did not
change, and says how many files that was. Look again, then answer for those.

- Accepting a whole group by the box on its heading, in a folder named for a
  type, can set [the folder's type](#saying-what-a-folder-holds) too, so files
  you add to it later follow. That does not happen if you tick its files one by
  one or leave one out, or if it would change a file you did not accept.
- To give a file another type than the suggested one, use **Type…**.
- A file whose type you set, or whose folder you set to anything but **Show**,
  is never suggested.

## Deleting media

Select rows and click **Delete…**, or delete a whole root from its row
menu. Deleted media leaves every collection, every channel's
[Breaks](Breaks) tab, and every channel's upcoming schedule at once. The files
on disk are never touched.

If something you are deleting is on the air right now, kraziTV asks whether
to let it finish or stop it now. If a channel would be left with nothing to
play, it says so before you confirm. A file that a show plays directly, or
that a special uses, cannot be deleted until you change that first.

A deleted file whose path still exists comes back on the next full **Scan** of
its root; **Scan new files** leaves it out, except as
[New files](#new-files) says. To keep files out for good, move them out of the
root.

## Keeping TMDB data fresh

TMDB asks that its data not be kept longer than six months. kraziTV refreshes
each title's facts in the background once they are five months old. If TMDB
cannot be reached for a long time, or rejects your key, the title,
description, genres, dates, and poster expire until a refresh succeeds, but
the match, the episode numbers, and your corrections stay. With a rejected
key, the refresh waits until TMDB accepts the key: paste a new one in
[Set up TMDB](Set-Up-TMDB#changing-or-removing-the-key).

---

**Next:** [Naming your files](Naming-Your-Files) if your matches need work,
otherwise [Collections](Collections).
