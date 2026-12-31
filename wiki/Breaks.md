# Breaks

A channel is more than its shows. The **Breaks** tab of a channel's
[Properties](My-Channels#channel-properties) lists everything else it can air:
the ads, the bumpers, and the rest of what plays around the shows. Every
channel has its own, so a kids' channel can have promos and no commercials.

What you put in a bucket airs from the next show on. The show on the air keeps
the breaks it has. A channel with nothing in its buckets plays its shows back to
back. [How programming works](How-Programming-Works#breaks) says where breaks go
and what fills them.

**Infomercials** are different: they air in place of your shows, every day at the
times you choose under [Infomercials](#infomercials).

## The six buckets

The tab has a bucket for each kind of clip. The kinds are the ones
[Media Library](Media-Library#saying-what-a-folder-holds) uses.

| Bucket           | For                                                     |
| ---------------- | ------------------------------------------------------- |
| **Commercials**  | Ads for a product                                       |
| **Filler**       | Shorts, gag reels, and anything else that fills time    |
| **Promos**       | Ads for the channel's own programs                      |
| **Bumpers**      | Short clips that lead into or out of a program          |
| **Station IDs**  | Clips that name the channel                             |
| **Infomercials** | Paid programs, long enough to be a program of their own |

A bucket holds collections and single files. One collection can be in the
buckets of several channels, so one pool of ads can serve them all. An empty
bucket reads **Nothing yet** and never airs, and there is no other switch to turn
it off.

## Adding to a bucket

Click **Add…** in the bucket. Tick the collections you want, or choose **Single
items** to tick files, then click **Add**. What you tick stays under **Selected**
while you search for more. It all joins the end of the bucket and can air any
time.

The list starts with only what fits the bucket. In Commercials that is files
whose type is **Commercial**, and collections holding at least one. Clear the box
that says **Only collections with a file marked Commercial**, or **Only files
marked Commercial**, to see everything. Until you do, a search looks only
through what the box lets in. You can add anything you find there, a TV
show included: a bucket airs what you put in it, whatever its type. If the list is
empty, kraziTV may not know yet which files are ads. Tell it in
[Media Library](Media-Library#saying-what-a-folder-holds).

What the bucket already holds is greyed out, so nothing is added twice.

If the bucket was changed in another window or browser, nothing is saved and your
picks are kept. Click **Add** again to add them to what it holds now.

## Using a whole folder

If your ads are in a folder of their own, you never have to add them one by one.
Click **Add…** in the bucket and choose **Folders**. You start at your media
roots; click a folder to look inside, and use the path above the list to go back.

Click **Make a collection…** beside the folder you want, then **Add to
Commercials**. The bucket gets a [folder collection](Collections#folder-collections)
of every file in that folder and the folders below it. Files you put there later
join it after a scan. If the folder already has a collection, that one is added
and no second one is made.

kraziTV may still count the files as shows. **Also mark this folder as
commercials** says what they are, so kraziTV stops looking them up on TMDB. In
another bucket the box names that bucket's kind. It starts ticked, unless TMDB
knows some of the files, since those may be real shows, or kraziTV couldn't find
out. You don't see the box when
the folder already has a type. To change the type later, use
[Media Library](Media-Library#saying-what-a-folder-holds).

The folder is added right away. Anything else you ticked stays under **Selected**
until you click **Add**.

If something goes wrong halfway, the window says what was done and what wasn't.
Click **Add to Commercials** again to do the rest.

If you close the window while the folder is still being added, kraziTV asks
first. Choose **Keep editing** to see how it ends. **Discard changes** closes the
window, but doesn't stop or undo the adding.

## What a bucket can air

Each row says whether it is a collection or a file, and how many of its files
can air. Under them the bucket says how much variety that makes and how long it
all runs, such as "About 60 different ads, 30:00 total." A file that is in two
of its rows counts once.

When a row gives fewer files than you expect, it may say why:

| It says                                                  | What it means                                                                                                                   |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Nothing in it yet**                                    | The collection is empty. Add files to it in [Collections](Collections)                                                          |
| **3 files are shorter than 3 seconds, too short to air** | Those files never air. The rest of the row still can                                                                            |
| **None of its 12 files can be played right now**         | The files are missing or could not be read. Check that their drive is connected, then scan it in [Media Library](Media-Library) |

Files that can't be played stay in their collection and count again once they
can. A clip shorter than 3 seconds never airs, because what follows it could not
be ready in time. It stays in its collection too.

## Hours

Anything in a bucket can be kept to certain hours. Say you have a collection of
late-night ads that don't belong beside the cartoons:

1. Open the collection's **…** menu in the bucket and click **Hours…**.
2. Choose **Only during certain hours**.
3. Set **From** to 10:00 PM and **To** to 4:00 AM, then click **OK**.

The row now reads **10 PM–4 AM** under its name. Hours that end before they
start run past midnight, as these do. They follow the server's programming
timezone, not your browser's, and the window says which one that is. See
[Settings](Settings#the-timezone) if it is not yours. **Any time** takes the
hours off again, and is how everything starts out.

The hours belong to that row, in that bucket, on that channel. A file that is in
two rows of a bucket can air in the hours of either one, or at any time if one of
them has no hours.

If the hours in a bucket leave part of the day with nothing to air, the bucket
says so: "Everything here airs only from 10 PM to 4 AM, so there are no
commercials during the day." That may be just what you want. If not, add
something that can air the rest of the time, or widen the hours.

If the bucket was changed in another window or browser, nothing is saved and what
you chose is kept. Click **OK** again to set it.

## Commercials

Commercials are the bucket that needs places inside your shows. When you add a
channel's first ones, the bucket says that kraziTV will look for places to put
them in this channel's shows. You don't need to do anything: it runs in the
background, soonest to air first. Click **Break Finder** there to see
[how far it is](Break-Finder#having-files-checked).

If you paused finding breaks, it waits until you press **Resume** in Break
Finder. Take out the last commercial and kraziTV stops choosing this channel's
shows to check. What it already found is kept.

A show that is already in the schedule doesn't change when kraziTV finds places in
it. Its ads air after it until then, and the places are used as the schedule grows,
about three days ahead. To use them sooner, change anything about the channel's
programming.

You can also [set the places yourself](Break-Finder). A break you put in a file's
first or last 3 seconds airs 3 seconds in from that end.

## Bumpers

Some bumpers lead into a break ("We'll be right back") and some lead back to the
show ("And now, back to our program"). Click **Sort bumpers…** under **Bumpers**
to say which is which. The button is off until the bucket holds a bumper that can
air.

The window lists every bumper the bucket can air, with its length. Under **Airs
when**, choose one:

| Choice               | The bumper airs                                                    |
| -------------------- | ------------------------------------------------------------------ |
| **Going to a break** | As a break starts                                                  |
| **Coming back**      | As a break ends and the same show goes on, never between two shows |
| **Either**           | In both places. Every file starts out this way                     |

Each choice is saved at once. To set several files together, tick them and click
the choice at the bottom. Ticks cover the page you are on, and turning the page
clears them.

**The choice belongs to the file**, not to this channel. It applies on every
channel that airs the file.

If a save fails, the window stays open, says why, and reads the list again. What
you ticked stays ticked, as long as the file is still on the page.

## Infomercials

Infomercials can take over part of the night. **From** and **To** under
**Infomercials** say when, every day: 2:00 AM to 5:00 AM until you change it. The
times follow the server's programming timezone, and a **To** earlier than **From**
is on the next day. Both times are saved when you leave the two fields or press Enter.

With nothing in the bucket, your shows play all night. Once something in it fits
between the two times, infomercials air there in place of your shows. The show that
is on at **From** finishes first. If that leaves the channel off the half hour, one
long break of commercials and filler can bring it back before the first infomercial.
There is none on a night that doesn't need it, without commercials or filler, or with
**Line up with the clock** on **Never**.

An infomercial always airs whole and ends by **To**. When the next one is too long
for the time left, your shows start early.

- **Too long to fit between From and To**, on a row, means that those files are
  longer than the whole time you set. They never air there unless you set more.
- **Nothing here can air from 4 AM to 5 AM** means that the [hours](#hours) you gave
  the rows leave out that part. Your shows play then, unless an infomercial that
  started earlier is still on.
- **This replaces your Horror rule from 2 AM to 4 AM** means that the rule and
  infomercials want the same hours, and infomercials win. Only the hours are
  compared, not days, dates, or priority. A [rule](Rules) whose dates are past, or
  one a higher rule outranks, is named too. A rule without shows isn't.
- **From** and **To** can't be the same time. Nothing is saved until one of them
  changes.

Tick **Hide titles in the guide** to list every infomercial as **Paid Programming**
in Program Guide and in Plex, as real channels do.

## Break settings

Under the buckets, **Break settings** says how this channel's breaks behave. It
appears once **Commercials** or **Filler** holds something. Each choice is saved
as you make it, and the program that is airing keeps the breaks it has.

| Setting                    | Choices, the first one to start with                 | What it does                                                                                  |
| -------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Line up with the clock** | **Every couple of hours**; **Every show**; **Never** | How often kraziTV tries to start a show on the hour or half hour, by the length of its breaks |
| **Commercials air**        | **During and between shows**; **Between shows only** | Whether commercials may interrupt a show. You see it once Commercials holds something         |
| **Ads in shows**           | **Light**; **Normal**; **Heavy**                     | How many ads a show gets. Yours to choose when the clock is on **Never**                      |
| **Ads in movies**          | **Light**; **Normal**; **Heavy**                     | How many ads a movie gets                                                                     |
| **Movie breaks**           | **Throughout**; **Before and after only**            | Whether ads may interrupt a movie                                                             |
| **Longest break**          | 3 minutes; anything from 1 to 10                     | How long a break should get before kraziTV makes another one instead                          |

The amounts come to about this much:

| Amount     | In each hour | In a 22-minute episode | In an 85-minute movie |
| ---------- | ------------ | ---------------------- | --------------------- |
| **Light**  | 4 minutes    | 1.5 minutes            | 6 minutes             |
| **Normal** | 10 minutes   | 4 minutes              | 14 minutes            |
| **Heavy**  | 16 minutes   | 6 minutes              | 23 minutes            |

- **Ads in shows** reads **Set by the clock** unless **Line up with the clock** is
  on **Never**, because filling the time to the half hour decides how many ads a
  show gets. What you chose before is kept, and is back when you choose **Never**.
- **Before and after only** puts at most 5 minutes on each side of a movie, so a
  long movie can get fewer ads than its amount.
- A break can run longer than **Longest break** when a show has too few places for
  more of them.

A channel with only promos, bumpers, or station IDs won't line up with the clock,
and the tab says so where the settings would be. Those clips are too short to fill
the time to the next half hour. Add commercials or filler to line up.

If a choice can't be saved, the tab says why and shows what is stored. If you had
already closed the window, it says so the next time you open the tab.

## What you'll see

Once something in your buckets can air, **Next few hours** at the bottom of the
tab shows what the buckets and settings do to your own channel. It lists the shows
after the one that is on now. Under each are its breaks: when each one starts and
how long it is, and whether it comes inside the show or after it. A show with none
reads **No breaks**. A show that starts within half a minute of the hour or half
hour is marked **On the half hour**.

The list is worked out again after every change you make on the tab. It is dimmed
until the new one is ready. It doesn't say which clips will air, because kraziTV
may still choose others. A [Special](Specials) has no breaks, so its shows aren't
listed. Where one comes before, between, or right after the shows, the list reads
**A Special, or off the air**.

A show marked **On the half hour** reads as that half hour even when it starts a few
seconds before it. The Preview tab and the Program Guide say 7:59 for a show that
starts 15 seconds before 8:00. Every other time is the same on all three.

**Commercials** also says how often you would see the same ad: "About 60 different
ads, 30:00 total. Each would air about 4 times a day." That is an estimate from
the ads in the channel's coming shows, and not a limit. Add more ads if it is more
often than you like. You don't see it when no ads would air in those shows, or
when some ads have [hours](#hours) and kraziTV can't look a whole day ahead.

The [Preview tab](My-Channels#the-preview-tab) lists the channel's next turns
instead, with any rule that chose each and when it ends, breaks included.

## Taking something out

Open the row's **…** menu and click **Remove**. It is saved at once. The
collection and its files stay in your library, and other buckets and channels
keep them. Remove the last row to turn the bucket off.

If a removal fails, the bucket says why and kraziTV reads the list again. "This
list was changed somewhere else, so nothing was saved." means another window or
browser changed the bucket first: look at the list as it is now, then remove what
you still want out.

Deleting a file or a collection from kraziTV also takes it out of every bucket
it was in. A bucket never stops you from deleting anything.

---

**Next:** [Break Finder](Break-Finder), which finds the places inside your shows
where a commercial can go.
