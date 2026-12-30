# Collections

A collection is a set of media a channel can play: every episode of a
series, all the films in a franchise, everything you tagged `Christmas`, or
a list you put together by hand. Channels play collections, so this is
where your channels' raw material comes from.

![Collections, Automatic tab](images/collections.png)

## Two kinds

**Automatic collections** keep themselves up to date. You pick one thing
they match on, and kraziTV adds every file that fits, now and after every
future scan. There are five kinds:

| Kind                | Keeps                                | In this order      |
| ------------------- | ------------------------------------ | ------------------ |
| **TV series**       | Every episode of one series          | Season and episode |
| **Movie franchise** | Every film TMDB lists in a franchise | Release date       |
| **Tag**             | Every file you gave that tag         | Release date       |
| **Genre**           | Every file TMDB puts in a genre      | Release date       |
| **Folder**          | Every file in one folder             | Path               |

**Manual collections** change only when you edit them. Use one when no
single rule describes what you want: a mix of favorite episodes from
several shows, say, or movies in the order you want them played.

Both kinds work the same on a channel. The channel decides the play order;
a collection's own order only matters when the channel plays it in
**Collection order**. See [Play order](Play-Order).

## Let kraziTV suggest them

On either tab, click **Discover collections…**. kraziTV lists
every TV series and movie franchise with at least two cataloged files, with
a reason and a member list. For each one:

- **Create automatic collection** makes it and keeps it up to date.
- **Save as manual collection** takes a snapshot that never changes.
- **Dismiss** hides it. Tick **Show dismissed** later to bring it back.

The dialog stays open so you can go down the list. When you close it,
Collections switches to the tab your new collections are on: **Automatic**
if you created any automatic collection, else **Manual**. Suggestions are
worked out fresh each time you open it, so come back after adding new
shows.

![Discover collections](images/discover-collections.png)

## Make one yourself

**New automatic collection…** on the Automatic tab asks what to match: a
series, a franchise, a tag, or a genre. Pick one and the dialog shows what
it would contain before you create it. Tags come from
[Media Library](Media-Library#tags).

![New automatic collection](images/new-automatic-collection.png)

**New collection…** on the Manual tab creates an empty collection and opens
it so you can fill it.

## Folder collections

A folder collection holds every file in one folder and in every folder
inside it, bonus features included. Drop a file in, scan, and it joins; it
never needs TMDB. Good for things TMDB knows nothing about, such as a folder
of old commercials.

To make one, open a channel's **Breaks** tab, click **Add…** in a bucket, and
choose **Folders**. See [Using a whole folder](Breaks#using-a-whole-folder). It is
named for the folder, and you can use it anywhere else you use a collection.

It has no **Change criterion…** button, and **New automatic collection…** does
not offer it. Excluding files and **Convert to manual…** work as usual.

If you delete the media root the folder is in, the collection stays but
empties. Add the root again and scan it, and the collection fills back up.

## Collection Properties

Clicking any collection opens its own window.

![An automatic collection's properties](images/collection-properties.png)

The top line tells you how much of it can air. Files that are missing or
too short stay in the collection but are skipped on the air. So are
commercials, filler, and other files made for breaks that an automatic
collection picked up by itself, such as a gag reel that matches the series. The
top line counts them as "for breaks only". To air one as a program, put it in a
manual collection, or add it to a channel as a show of its own. A member that is
not a show or movie has its type, such as **Commercial**, beside its title.

**Automatic collections** show their members read-only. To keep one file
out, click **Exclude from this collection** on its row. The exclusion
sticks through every rescan until you tick **Show excluded** and restore it.
It affects this collection only; the file stays in the catalog and in every
other collection.

- **Change criterion…** switches what the collection matches on and keeps
  your exclusions. A folder collection does not have it.
- **Convert to manual…** freezes the current members so you can edit them,
  and clears its exclusions. Files counted as "for breaks only" then air like
  the rest, so kraziTV tells you how many will before you confirm. Files that are
  missing, too short, or could not be read are not in that number. Remove any you
  don't want afterwards.
  This cannot be undone.

![A manual collection's editor](images/collection-editor.png)

**Manual collections** have an editor with the catalog on the left and the
members on the right. Search or filter the catalog, tick files, and click
**Add selected**, or **Add all** to take every match. **Filter…** is the one
[Media Library has](Media-Library#finding-things), so ticking **Commercial**
under **Type** lists only your commercials. If nothing has been
scanned yet, the catalog side offers **Open Media Library** so you can add a
media root first. Reorder members with
the up and down buttons, **Move to top**, **Move to bottom**, or **Move to
position**,
or **Sort all by path** for episode order. Nothing changes until you click
**Save changes**.

**Find breaks…** at the top has kraziTV look for places for commercials in the
collection's files that haven't been checked yet. It asks first and says how many
there are. Save your changes before you press it. See
[Having files checked](Break-Finder#having-files-checked).

**Rename** and **Delete collection** sit at the top. A collection that a
channel plays, from its lineup or from a special that has not ended, cannot
be deleted; remove it from the channel first. Deleting a collection also takes
it out of the [Breaks](Breaks) tab of every channel that has it there, and being
there never stops you from deleting it.

## Collection types

Once you have automatic collections of more than one kind, a **Collection
type** filter above the Automatic grid narrows it to one kind, such as
every tag collection. The same filter appears wherever you
pick a collection for a channel. It is only a way to find things; it never
affects what airs.

---

**Next:** [My Channels](My-Channels), where collections become television.
