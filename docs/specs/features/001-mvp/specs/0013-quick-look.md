# Quick Look For New Files

Status: Implemented

## Problem

kraziTV learns about a new file only when the owner clicks **Scan**. Someone who
adds an episode and forgets has a file that never airs, and nothing says so.
Scanning on a timer would fix that at a poor price: a scan reads every file
again, though most days nothing has changed.

## Goals

- Notice new and changed files within a day, without being asked.
- Cost almost nothing on a day when nothing changed.
- Tell the owner once, and add the files in one click.
- Read only the files that are new or changed.

## Non-goals

- Adding files without asking. An "always scan new files" setting can come later.
- Watching folders live. It is unreliable on network drives and would still need
  this as a backup.
- Announcing missing files. Only a scan decides that a file is missing.
- Changing what **Scan** does. It still reads every file, for when something looks
  off.

## What We Measured

On 2026-12-26, listing the owner's eight roots and reading each file's size and
modified time took 1.3 s for 14,508 files on local disks. The disks had likely
been read recently, so a first look after a restart, or one over a network, will
be slower. It opens no media file.

The same run found 53 files with no stored size. The look must not report such
files as changed every day.

## User-Facing Behavior

### The look

kraziTV looks 5 minutes after the server starts and every 24 hours after that.
There is no progress to watch.

Account Settings gains a task, **Look for new files**, after **Choose video
encoder**. It opens one tick box, **Look for new files every day**, ticked at first. Someone whose drives sleep may want it off, since a look wakes them.
Turning it off clears the waiting counts and Gregg's reminder. Turning it on
looks right away, and what it finds shows as soon as it ends.

### Gregg

A [tray reminder](../../004-release-polish/specs/0006-tray-reminders.md), placed
after **Collections ready**, shows while an enabled root has new or changed files
and no scan or lookup runs.

| Title              | Sentence                                                                        | Quip                                          | Main action        |
| ------------------ | ------------------------------------------------------------------------------- | --------------------------------------------- | ------------------ |
| 12 new files found | They were added to TV Shows since your last scan. kraziTV will read only these. | More paperwork. It was only a matter of time. | **Scan new files** |

- More than one root reads "They were added to TV Shows and Movies since
  your last scan." or "They were added to 3 folders since your last scan."
- Changed files count too: "12 new or changed files found", with "added to or
  changed in" in the sentence.
- It keeps the usual **Remind me later** and **Don't remind me**. Once answered,
  it opens by itself again only when the look finds files it had not found then.
  Files found after a scan cleared the earlier ones count as new ones, and
  **Collections ready** counts the same way. Turning the look off and on
  finds nothing new by itself. What was answered is kept for each root, so a root
  that has not been looked at again changes nothing.

### Media Library

A root with files waiting shows "12 new files" in its row. The menu of every
enabled root that has been scanned gains **Scan new files**, files waiting or not,
so it still works with the daily look off. Both work whatever the owner told
Gregg. Gregg's button starts
the same scan on every root that has files waiting, and skips busy ones.

The scan shows the usual progress dialog, titled **Scanning new files**, when
started from Media Library. Its counts cover only the new and changed files. When it
finds none, it ends with "No new or changed files were found." Files it left because they
were just written are named instead: "1 file was added in the last 15 minutes and
may still be copying. Try again in a few minutes."

### Files the owner deleted

A file deleted from kraziTV but still on the drive is not new. The look leaves it
out, and so does **Scan new files**. A full **Scan** still brings it back, as
[spec 0010](0010-catalog-removal.md) has it. A changed file the owner deletes
leaves the waiting count at once, without another look.

Files deleted before kraziTV had the look leave no record once purged, so any
still on the drive then count as new. Scanning them in and deleting them again records them.

## Technical Behavior

### What counts

The look lists each root with `discoverMediaFiles`, so it accepts exactly what a
scan accepts, then compares each file with the catalog by path key.

| File                                                           | Result                                                |
| -------------------------------------------------------------- | ----------------------------------------------------- |
| Not in the catalog                                             | New                                                   |
| Its size or modified time differs from what was probed         | Changed                                               |
| In the catalog with no stored size, or whose last probe failed | Not counted                                           |
| Marked missing, and now back                                   | New                                                   |
| Deleted by the owner                                           | Not counted                                           |
| Written in the last 15 minutes, by modified or change time     | Left for the next look, since it may still be copying |

### Which roots

A root is skipped, and its last result kept, when it:

- is disabled, or has never been scanned;
- has a running scan job;
- cannot be read, or does not answer within 10 minutes;
- has still not answered an earlier look, or two other roots have not; or
- lists no files while the catalog has some, which is how an unmounted drive
  often looks, or names nothing any more once its files have been read.

A skipped root is logged, never shown as an error, and tried again next time.
Roots are looked at one after another. A look never writes to the catalog.

A drive that never answers holds one of the four threads Node reads files on
until it does. So a look makes one file call at a time, and none starts while two
are unanswered: looks never hold more than two threads. That includes the
listing: a look reads a folder's names, then asks for each entry's type in turn.
An entry that alone cannot be read is left out of the look. Looks also share
[a limit of three](0009-background-catalog-scans.md#file-calls) with the
server's other calls to media drives, such as a scan's. The
cost is that healthy roots may wait for a dead drive to answer. Each pass first
gives earlier looks 10 minutes to finish, so a drive that was only slow is not
skipped.

A held thread also keeps the server from exiting when it is stopped. Once the
clean shutdown has finished, a process still alive 5 seconds later logs one line
and ends itself. In a container without an init it cannot, and the container's
own stop timeout ends it.

### Scanning new files

A new scan job kind, `new_files`, beside `scan` and `retry`:

```text
discovering -> probing -> enriching -> committing -> completed
```

- It lists the whole root again rather than trusting the look, which may be a day
  old, and then probes and looks up only new and changed files.
- The commit adds and updates those files. Because it has the full listing, it
  also marks missing files as a scan does, so replacing `Episode.avi` with
  `Episode.mkv` does not leave both in a collection.
- It ends in `failed` with `media_root_unavailable`, changing nothing, when the
  root lists no files while the catalog has some.
- It leaves `last_scanned_at` alone, which records full scans.
- Its commit deletes the [saved probes](0009-background-catalog-scans.md#saved-probes)
  of the files it probed, so the next **Scan** reads them again, and no others.
- Everything after a scan's commit follows as usual: purge, automatic
  collections, the schedule pass, and later the
  [break scan](../../006-breaks-and-branding/specs/0001-break-detection.md).
- Finishing either kind of scan leaves the root with no waiting files.

### API

- Each root in `GET /media-roots` gains `newFiles`: the new and changed counts
  and when the look ran. It is `null` until a look has answered for the root, and
  again once the look is turned off. A completed scan answers too, with nothing
  waiting, whether the look is on or off.
- The setting has a read and a write, as the video encoder setting does.
- `POST /media-roots/:id/scan` accepts an optional `kind` of `new_files`. Its responses
  gain only how many files were left as still copying.

## Data Model Impact

- `server_settings` gains whether the daily look runs, true by default.
- `deleted_media_files`: media root and path key. Written when the owner deletes
  an item, since a purge removes its row. A completed full scan clears the
  entries of the files it listed, which it brought back, and entries go with
  their root. The rest stay, since a file may be unlisted only because its drive
  or subfolder is unmounted. So a new file put where a deleted one was really
  erased also waits for a full **Scan**.
- The look's results live only in memory. A restart looks again.

## Architecture Boundaries

| Area              | Impact                                                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schedule          | Only through the usual pass after a scan.                                                                                                                                           |
| Playout timeline  | None.                                                                                                                                                                               |
| Channel state     | None.                                                                                                                                                                               |
| kraziBrain        | None.                                                                                                                                                                               |
| SignalPackager    | None.                                                                                                                                                                               |
| Provider adapters | None.                                                                                                                                                                               |
| `packages/media`  | Discovery, which shares [a limit on file calls](0009-background-catalog-scans.md#file-calls) with the look. The prober's read of a file's size and times is shared with the server. |
| `apps/server`     | The timer and its setting, the comparison, the new job kind, and the deleted files.                                                                                                 |
| `apps/web`        | One tray reminder, Media Library's row and menu, and the setting.                                                                                                                   |

## Open Questions

None.

## Acceptance Criteria

- A file added to a scanned root is reported by the next look, and **Scan new files**
  adds it with exactly one probe.
- A look that finds nothing runs no ffprobe, writes nothing to the catalog, and
  shows nothing.
- An unreadable root, and one that lists nothing while the catalog has files,
  report no change and mark nothing missing.
- A file still being copied is not reported until a look at least 15 minutes
  after its last write.
- **Scan new files** a minute after a file was added says it may still be copying,
  never that nothing was found.
- A file that failed its probe is not reported again on every look.
- A file the owner deleted is neither reported nor added by **Scan new files**,
  and a full **Scan** brings it back. Deleting a file already counted takes it off
  the count.
- Replacing a file under a new name leaves one available item after **Scan new
  files**, once the new file is 15 minutes old.
- After **Remind me later**, the balloon does not open by itself again until a
  look finds more files, also when the look is turned off and on in between.
- With the daily look off, no look runs, including after a restart, no count or
  reminder shows, and **Scan new files** still adds new files.
- Turning it on starts a look without waiting a day, and its count shows without a
  reload.
- The wiki's Media Library page explains the look and **Scan new files**, and its
  Account Settings page explains the setting.
