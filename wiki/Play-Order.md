# Play order

Every show that plays a collection has a play order: how it goes through
the collection, turn after turn. You pick it when you add the show and can
change it in the show's Properties.

| Play order           | What it does                                                                                  |
| -------------------- | --------------------------------------------------------------------------------------------- |
| **Collection order** | Top to bottom, as the collection is saved. Best for manual collections you arranged yourself. |
| **Episode order**    | Season by season, episode by episode. Specials (season 0) come first.                         |
| **Release order**    | Oldest first, by release or air date. The natural choice for movie franchises.                |
| **Random**           | A random pick each time. Things can repeat.                                                   |

Episode and release order need season and episode numbers or a release
date, from TMDB or your own corrections. A file without them plays after
everything else. Open the
show's **Up Next** tab to see the order kraziTV will use, with anything it
could not place flagged.

The play order belongs to the channel, not the collection. One channel can
play a series in episode order while another plays it at random, and
neither changes the collection itself.

## Where a show is up to

A show continues from where it left off each turn. Change its play order
and it starts keeping a separate place for the new order; switch back and
the old place is still there.

If programs leave the collection, the show goes on after the latest one it
aired that is still there, or from the beginning if none is. You can swap
files for better copies and delete the old ones, in either order: the show
goes on after the new copy of the episode or movie it aired last. For that,
kraziTV has to know what both files are, from TMDB or, for an episode, your own
corrections.

Two kinds of collection need a little more care:

- **A manual collection in collection order.** You add the new files yourself,
  and they go to the end. The show carries on with the rest of your list, and
  plays the new copies when it gets to the end. To keep the old order, move each
  copy to where the old file was. If a program the show has not played yet
  stands in front of the new copies, the show plays that one first, and then
  the copies after it again. This also goes for an automatic collection you
  converted to manual. If your list has the same episode or movie in two files,
  swapping files can make the show go back and play several programs again. The
  same can happen if you changed the order of the list after the show played it.
- **A folder collection in collection order.** It is sorted by path, and the
  show goes on after the new copy, wherever that sorts. A copy whose name sorts
  last starts the show over, so give the new files names that sort where the old
  ones did.

**Random** is not truly random: kraziTV draws each pick from a fixed
sequence for that channel and collection, so the Up Next tab can show you
the upcoming picks. **Reshuffle…** on that tab swaps in a new fixed
sequence; see below.

![A random show's Up Next tab, listing its upcoming picks](images/show-properties-up-next.png)

## Starting over

In the show's Properties, on the **Up Next** tab, **Restart from the
beginning…** sends the collection back to its first program on this
channel. On a **Random** show the button reads **Reshuffle…** and starts
the random picks over in a new order instead; each reshuffle gives another
new order. The button appears once the play order shown is the saved one.
Whatever is airing finishes first. Only that collection in that play order
on that channel is affected.

---

**Next:** [Wheels](Wheels).
