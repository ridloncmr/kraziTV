# Off air and other screens

A channel always broadcasts, even when no program is scheduled. Here are
the three things viewers can see instead of a program.

## Off air

**Off air** is planned time with no program in it. It happens only around
[specials](Specials): before one, when regular programming cannot fit
another whole program in; or inside one, when its programs end before the
end you set.

- **Viewers** see a black screen reading **Programming resumes at 8:00
  PM**, with silence. The time is when listed programming starts again, in
  kraziTV's programming timezone.
- **The Program Guide** and the Plex guide list it as **Off air**.
- **My Channels** and **Live Monitor** say **Off air — programming resumes
  at 8:00 PM**.

If you would rather not have the gap, move the special's start to when the
program before it ends. If that program is on the air when you save, the
preview offers **Let it finish**, which does this for you.

## Programming offline

**Programming offline** appears when a program cannot be played: its file
is missing, cannot be read, or stopped partway. The channel stays on the
air with this card until the next scheduled program begins, so viewers are
never disconnected.

Check the file in [Media Library](Media-Library). While the catalog still
lists it as available, the program keeps failing until the file is fixed or
the root is scanned again. Once a scan marks it **Missing** or **Could not
be read**, the channel skips it in future turns.

If the card shows for only a second or two partway through a program, the video
converter crashed, and kraziTV started it again where it stopped. It does this
after every crash. Usually it is quick enough that no card shows. Only when a
program keeps crashing at the same spot does the card stay until the next one.

The card can also show for a few seconds between two programs while kraziTV
saves a scan of many thousands of files. Nothing is wrong with either program,
and the next one starts from its beginning.

It can also show for a few seconds when a program's file is slow to open, such
as on a disk that has to wake up. The program starts from its beginning as soon
as the file opens, and its last seconds are cut if it started too late to finish.

A file that ends sooner than it should, such as one that was only partly copied,
holds its last picture without sound for up to three and a half seconds. If more
than that is missing, the card shows after it. Copy the file again and scan the
root.

## Nothing scheduled

If a channel has nothing it can play at all, there is no broadcast: My
Channels reports that nothing is scheduled and TV shows **No signal**.
[Troubleshooting](Troubleshooting#a-channel-says-nothing-is-scheduled-right-now)
walks through the causes.

---

**Next:** [Scenarios](Scenarios).
