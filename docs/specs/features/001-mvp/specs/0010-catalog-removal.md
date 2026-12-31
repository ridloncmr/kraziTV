# Catalog Removal

Status: Implemented

This spec lets a user remove a media root, with every media item under it, or
remove individual media items from the catalog. [0002-media-catalog](0002-media-catalog.md)
only ever adds roots and marks vanished files `missing`, and its implementation
plan deferred root deletion. This spec fills that gap. By default it leaves
what a channel is airing alone; the user can choose to interrupt it instead.

This spec uses **catalog removal** and **purge** as `GLOSSARY.md` defines
them.

## Problem

Nothing that enters the catalog can leave it. A root added by mistake, a drive
that is gone for good, or `missing` and `probe_failed` items that will never
come back all stay in the Media Library and the catalog picker forever.
Disabling a root only stops it from being scanned; its items stay listed and
stay in collections.

Deletion is more than a new route, because the schema and the playout code
assume catalog rows are permanent:

- `media_items.media_root_id`, `media_collection_items.media_item_id`,
  `programming_blocks.media_item_id`, and `schedule_entries.media_item_id` are
  foreign keys without cascade, so a plain delete fails while anything
  references the row.
- Schedule entries are never pruned, so every item a channel has ever aired is
  referenced by that channel's schedule history.
- The playout queries inner-join schedule entries to media items because
  "production never deletes media items"
  ([playout-repository.ts](../../../../../apps/server/src/playout/persistence/playout-repository.ts)).
- [ADR 0003](../../../../adrs/0003-materialized-schedule-entries.md) says
  configuration changes must not silently change what is currently airing,
  and that regeneration begins at the end of the current program.

## Goals

- Remove a media root and all of its media items in one action.
- Remove one or more selected media items in one action.
- Show what a removal will do before the user confirms it: how many items go,
  what is airing them, and which channels are left with nothing to play.
- Take removed media out of the catalog, its collections, and every channel's
  future schedule immediately.
- By default, let an entry that is airing removed media finish as scheduled,
  then purge the removed rows.
- Let the user choose instead to stop what is airing and rebuild those
  channels' schedules from now.
- Never interrupt a broadcast signal unless the user chose to.

## Non-goals

- Deleting files from disk. Removal only touches the catalog.
- Excluding paths from future scans. A removed item whose file still exists
  under an enabled root comes back on that root's next scan.
- Undo or a recycle bin.
- Removing a programming block's single media item automatically. The user
  changes or deletes the block first, as collection delete already requires.
- Keeping guide history for removed media. Ended schedule entries that point
  at a removed item are deleted with it.
- Switching a running broadcast signal to new programming without
  disconnecting viewers. Interrupting stops the channel stream worker; see
  [Interrupting what is airing](#interrupting-what-is-airing).
- Offering the interrupt option anywhere other than catalog removal, such as
  collection edits or manual regeneration. The schedule capability is built so
  a later spec can expose it there.
- Changing a root's path. Paths stay immutable; remove the root and add a new
  one.

## User-Facing Behavior

### Starting a removal

The Media Library labels catalog removal **Delete**, as My Channels labels
channel deletion. The API, code, and docs keep the domain term **catalog
removal**.

- Each row in the Media Library's media roots table gains a **Delete…**
  action beside **Disable** and **Scan**.
- The cataloged media table gains row and range selection, using the controls
  collections already use (`row-click.ts`, `use-range-toggle.ts`). On the
  pager's line, right-aligned, a **Delete…** button is enabled while at least
  one row is selected, and **Clear selection** releases every selected row.

Either opens a **Delete media root** or **Delete media** window dialog, which
first asks the server for a removal preview and shows `Checking…` until it
answers.

### Confirmation dialog

The dialog shows, from the preview:

1. What goes: the root's path and its item count, or the selected item count.
2. Fixed notes: files on disk are not touched, and collections lose these
   items. For item removal: items whose files still exist return on the next
   scan of their root.
3. **Now airing**, only when removed media is on air. It lists each channel,
   for example `69 Reruns: Pilot, until 9:30 PM`, and offers a choice:

   | Choice                                   | Effect                                                                                                                                    |
   | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
   | **Let it finish** (selected by default)  | The program plays to its scheduled end. The channel's schedule changes after it.                                                          |
   | **Stop it now and rebuild the schedule** | The channel's schedule is rebuilt from now. Anyone watching these channels is disconnected and must tune in again to see the new program. |

4. **Channels left with nothing to play**, only when the removal leaves an
   enabled channel without schedulable media. It names each channel and says
   it goes off air after its current program, or right away when **Stop it
   now** is selected. The confirm button then reads **Delete anyway**.

**Delete** (or **Delete anyway**) sends the removal with the chosen airing
option. **Cancel** closes the dialog and changes nothing.

A refusal in the preview shows its message in place of the sections above,
and only **Close** is offered:

| Refusal                                         | Message                                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A scan of the root is running                   | `This media root is being scanned. Cancel the scan or wait for it to finish.`                               |
| A programming assignment plays one of its items | `Channel 69 plays one of these items directly from a programming assignment. Change that assignment first.` |
| An item no longer exists                        | `Some of the selected media is no longer in the catalog. Refresh and try again.`                            |

The assignment message lists every channel number involved.

### After confirming

- On success the dialog closes, the removed media leaves both tables, item
  selection is cleared, and the request feedback reports the result, for
  example `Deleted /media/tv and 1,204 media items.`
- With **Let it finish** and media still airing, the feedback adds
  `Channel 69 finishes its current program first.`
- With **Stop it now**, the feedback adds `Channel 69 restarted on its new
schedule.` If stopping a channel failed, it says
  `Channel 69 could not be stopped; it switches at the end of its current
program.`
- If the server reports that the removal now has a different impact than the
  preview showed (see the API), the dialog stays open, shows the new preview,
  and asks for confirmation again.
- Item removal is all or nothing: one refused item refuses the whole request.

## Technical Behavior

### Removal impact

One read computes a removal's impact from a target (a root, or a list of item
IDs). The preview route runs it in a deferred read transaction, and the
removal runs the same function inside its immediate transaction, so the two
never disagree about the rules.

The impact holds:

- the refusal, if any, in the order the API tables list;
- the item count;
- each channel whose airing entry points at a removed item, with that
  entry's title and `endsAt`;
- each enabled channel left unschedulable: its programming block draws from an
  affected collection that has schedulable members now and would have none
  after the removal;
- the affected channels (below).

### Removal

Removal is one schedule input change through
`ScheduleService.applyInputChange` with a new reason, `media_removed`. It runs
in one immediate transaction at one effective time and does the following in
order:

1. Compute the impact and return its refusal without writing anything. If the
   request did not set `allowUnschedulable` and the impact lists channels left
   unschedulable, return that refusal too.
2. Set `removed_at` to the effective time on every removed item, and on the
   root for a root removal. Take the items out of every collection exclusion,
   and drop what else was set on them that a scan would leave as it was, such
   as an own clip type, a bumper's direction, and breaks.
3. Take the removed items out of every bucket and collection, and rewrite each
   affected bucket's and collection's positions as contiguous and zero-based,
   in their previous order. A channel whose bucket named one advances its
   configuration revision once.
4. Name the affected channels, as the impact read them before steps 2 and 3:
   every channel whose programming draws from an affected collection or that
   has one in a bucket, every channel with a removed item in a bucket, and
   every channel with a schedule entry that ends after the effective time and
   points at a removed item.
5. Regenerate each affected channel, the interrupted ones first. Only the first
   few channels are regenerated in this transaction. The rest are marked in it as
   waiting, and each is regenerated in a transaction of its own right after, before
   the request is answered. The rest of each one's 72 hours is generated after the
   answer. If one fails, or the server stops in between, whatever
   generates for that channel next does it first, at the latest when the server
   starts, so none stays on its old schedule:
   - With `airing: "finish"`, as any input change does: entries from the
     regeneration boundary on are deleted, playback progress is restored, and
     the airing entry stays.
   - With `airing: "interrupt"`, a channel whose airing entry points at a
     removed item is interrupted (below). Every other affected channel
     regenerates as with `finish`.

   A disabled channel loses its future entries and gets no new ones, as today.

After the commit, the server stops the channel stream worker of every
interrupted channel (below). Ten seconds after a removal, it purges whatever is
purgeable (below).

The purge is not part of the transaction, because a channel due to change
programs waits for the database, and deleting a long history would keep it
waiting until its viewers are cut off. A failure before the commit changes
nothing and answers `500`. A failure after it leaves the removal in force: the
files are gone from every list and no future program plays them, and the next
purge deletes what is left of their history. The exception is a channel still
waiting to be regenerated: until it is, it airs its old schedule, so it can start a
removed file, which then plays to its end.

A removal holds the database connection from its first read to its commit, and
a channel due to change programs waits for it. A viewer is cut off when the next
program is not on the air eight seconds after the last one ends. What decides
that is whether the removal changes the next program:

- **It does not.** The worker airs the program it had prepared as soon as the
  removal commits, however many removals follow each other
  ([ADR 0008](../../../../adrs/0008-shared-active-channel-stream-workers.md),
  amended on 2026-12-29).
- **It does**, because the program's own file goes, or the schedule moves. FFmpeg
  starts on the new one after the commit, which takes about 1.7 s more. The new
  program counts as airing once its start has passed, so no later removal
  replaces it.

Measured on 2026-12-29 on a 12-core desktop with 20,000 files in 100 shows on 30
channels that all play every show, one viewer whose program ends 1 s into the
first removal, and an FFmpeg that takes 1.7 s to start:

| Removal                                                 | Cores idle | Connection held   | Next program       | Cut off |
| ------------------------------------------------------- | ---------- | ----------------- | ------------------ | ------- |
| 4 of 100 files, 0 or 1 s apart, next program kept       | 3 to 7     | 1.5 to 3.0 s each | 1.1 to 2.4 s late  | 0 of 4  |
| The same, next program replaced                         | 5 to 9     | 1.5 to 2.3 s each | 3.0 to 4.1 s late  | 0 of 7  |
| 19,500 files, next program kept                         | 0          | 4.0 to 4.2 s      | 3.1 to 3.3 s late  | 0 of 2  |
| 19,500 files, next program deleted                      | 0          | 4.1 s             | 4.9 s late         | 0 of 1  |
| 10,000 files, 80 of them in each of 150 buckets         | 0 and 9    | 4.0 and 2.5 s     | 4.8 and 3.2 s late | 0 of 2  |
| 10,000 files, 800 of them in each of 150 buckets        | 7 and 9    | 3.9 and 3.3 s     | 3.0 and 4.1 s late | 0 of 2  |
| 10,000 files, 4,000 added singly to each of 150 buckets | 1          | 12.1 and 12.8 s   | never              | 2 of 2  |

The limit is therefore how long one removal holds the connection past the end of
the program: about eight seconds when the next program stays, and about six when
the removal deletes it. Neither was reached without filled buckets here, but an
earlier run with every core busy held the connection for 7.7 s and cut off a
viewer whose next program was deleted. Buckets add most: in the last row they
hold 600,000 files added one at a time, where an owner would add a collection.

No one step takes most of the time without buckets: about half was regenerating
the channels, some 35 ms each, and more once they air breaks. Since CLOCK-015 most
channels are regenerated after the removal's own transaction, so the table shows
what a removal held before that. The removal itself still cannot stop halfway. A
second database connection for looking up what airs
next was measured and left out. It cannot see the new schedule before the commit,
and after it a lookup takes 5 ms on either connection, so it does not help the
viewer who is cut off. It only spares a program that stays its FFmpeg start when
the lookup itself falls into the removal: 1.1 s late instead of 2.5 s.

Steps 2 and 3 use set-based statements keyed by root or by a JSON list of item
IDs, never one statement per item, so removing a root with thousands of items
stays a handful of statements, plus a few for each bucket that named one.

Removing items from a collection changes membership exactly as a membership
replacement does today. Each affected channel's regeneration works out where
its shows resume: after the latest program they aired that is still in the
collection, as the file that aired or another of the same episode or movie. In a
manual collection played in its saved order, another file counts only where it is
next in line. A removal writes no playback progress itself; the purge records
what the shows aired of the files it deletes, by content, so this holds after
their entries are gone. A channel the show was taken off works it out when the
show returns. The 2026-12-29 amendment of
[ADR 0009](../../../../adrs/0009-programming-blocks.md) has the rule and its
limits.

### Interrupting what is airing

Interrupting a channel is a new `ScheduleService` capability, used here only
for catalog removal:

1. In the transaction that regenerates the channel, delete its airing entry along
   with every later entry, and work out where its shows resume as any regeneration
   does (above). Only the entry airing at the removal is ever interrupted: if the
   channel had to wait and another program airs by then, that one plays to its end.
2. Generate new entries starting at the effective time, not at the deleted
   entry's end. The interval from the deleted entry's start to the effective
   time is left empty, in the past.
3. Advance the schedule revision once, as any regeneration does.
4. As soon as that commits, without waiting for other channels, stop the channel's
   stream worker through the same runtime
   stop that channel disable uses (`ChannelStreamManager.stopChannel`, with its
   deadline), with a new stop reason, `interrupted`. The stop takes the
   channel's lifecycle lock, so it cannot interleave with a disable, delete, or
   re-enable of the same channel.
5. Subscribers are disconnected. The next tune starts a new worker, which
   reads channel state from the new schedule and joins the new program at its
   offset.

A channel with no running worker is interrupted in the schedule only; there
is nothing to stop.

A failed or timed-out stop does not roll anything back. It is logged and
reported in the removal result. What the channel does next follows
[ADR 0008](../../../../adrs/0008-shared-active-channel-stream-workers.md):

| Stop outcome        | What follows                                                                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Failed              | The manager already closed the channel's subscribers and keeps the worker's cleanup; the next tune retries that cleanup before starting a worker on the new schedule.                                                    |
| Not interrupted     | Its regeneration failed, or its program had ended. The worker is not stopped, the result lists the channel as not stopped, and the worker switches at the end of its current program.                                    |
| Missed its deadline | The worker may still be running. It keeps playing the removed item's file (files are never deleted) until the deleted entry's original end, then gets the existing `stale_entry` result and recovers by fresh selection. |

The stop must reuse the existing stop-with-deadline logic in
`channels/routes/channel-runtime-stop.ts`, moved where both callers reach it
if needed, never copied. Unlike disable, removal does not answer a failed stop
with `channel_runtime_cleanup_failed`, because nothing needs to be retried.

### Purge

A removed item is purgeable when no schedule entry that points at it ends
after the purge time. Purging an item deletes every schedule entry that points
at it (all of them have ended) and then the item row. A removed root is purged
once it has no item rows left. The programming block an entry aired in keeps
its place in the rotation and counts what the purge deleted, so a regeneration
after a purge schedules what the removal did.

A purge deletes each channel's entries in a transaction of its own, under write
authority, and advances that channel's schedule revision once in it. The item
rows and removed roots go in a last transaction. Those entries have ended, so no
guide window or playout read that starts at or after now changes. A purge that
stops partway leaves every channel whole, and the next one goes on from there.

After an interrupt, nothing holds the removed items, so that purge removes
everything. Only **Let it finish** leaves rows waiting.

Purge runs:

- ten seconds after a removal ends, or after the last of several. One that
  starts before then cancels the wait, or stops the purge that is running at its
  next transaction, and the wait starts anew when it ends, refused or not;
- after every completed scan commit;
- at startup, before `ensureAllEnabled`;
- inside `POST /media-roots` when the new path matches a removed root (below).

Rows waiting for purge are invisible to every user-facing read, so purging
them late changes nothing anyone can see, except that an ended reservation that
played a removed item stays listed until then. No timer waits for a program to
end; see [Decisions](#decisions).

### Catalog reads and writes

- `GET /media-roots`, `GET /media-items`, `POST /media-items/search`,
  `POST /media-items/matches`, the collection catalog picker, and collection
  member reads ignore removed rows. `GET /media-items/:id` and every route
  addressing a removed root return the existing `404`.
- `POST /media-roots` for a path whose identity matches a removed root that is
  not yet purged runs a purge first, then creates the root. If an airing entry
  still holds one of the old root's items, it returns `409`
  `media_root_removal_pending` with `airingUntil`. The unique `path_key`
  constraint stays as it is.
- A scan that rediscovers a removed item's file treats it as newly discovered:
  a removed row that is not yet purged has its `removed_at` cleared and is
  updated like any rescanned item, and a purged one is inserted with a new ID.
  Either way it has no collection memberships, bucket places, or collection
  exclusions.
- The scan writer treats a root removed before its commit like a deleted root:
  the job fails with `media_root_not_found`, as
  [0009](0009-background-catalog-scans.md) already defines.
- Playout queries keep their inner join. A row is purged only after every
  entry pointing at it has ended or been deleted, so the join still holds for
  every entry a worker can read as current or following. A worker whose cursor
  entry was purged or interrupted gets the existing `stale_entry` result.

### API

```text
POST /catalog-removals/preview   report what a removal would do; writes nothing
POST /catalog-removals           remove a media root or media items
```

Both take the same body. `preview` ignores `airing` and `allowUnschedulable`.

```ts
interface CatalogRemovalRequest {
  /** One media root with all its items, or one or more unique item IDs. */
  target: { mediaRootId: string } | { mediaItemIds: string[] };
  /** What happens to an entry airing removed media. Defaults to "finish". */
  airing?: "finish" | "interrupt";
  /** Remove even when enabled channels are left with nothing to schedule. */
  allowUnschedulable?: boolean;
}
```

`preview` returns `200` with the impact:

```ts
interface CatalogRemovalImpact {
  itemCount: number;
  airing: {
    channelId: string;
    channelNumber: string;
    mediaItemId: string;
    title: string;
    endsAt: string;
  }[];
  channelsLeftUnschedulable: { channelId: string; channelNumber: string }[];
  /** Channels whose schedules the removal regenerates, in ID order. */
  affectedChannelIds: string[];
}
```

The removal returns `200` with its result:

```ts
interface CatalogRemoval {
  removedItemCount: number;
  /** Channels still airing removed media under "finish", with end times. */
  finishing: { channelId: string; endsAt: string }[];
  /** Channels interrupted under "interrupt", in ID order. */
  interruptedChannelIds: string[];
  /** Interrupted channels whose stream worker did not stop in time. */
  stopFailedChannelIds: string[];
  /** Channels whose schedules regenerated, in ID order. */
  affectedChannelIds: string[];
}
```

Refusals, in check order, for both routes:

| Condition                                                                  | Response                                                       |
| -------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Body invalid, empty item list, or duplicate IDs                            | `400` `invalid_request`                                        |
| Root not found or already removed                                          | `404` `media_root_not_found`                                   |
| Any item ID unknown or already removed                                     | The existing unknown-media-items response with those IDs       |
| The root, or any item's root, is being scanned                             | `409` `scan_in_progress`                                       |
| A programming block's single item is removed                               | `409` `media_item_in_use` with `channelIds` and `mediaItemIds` |
| Removal only: channels left unschedulable and `allowUnschedulable` not set | `409` `channels_left_unschedulable` with the current impact    |

The scan check reads the scanner's in-memory registry; the scan writer's own
commit check covers a scan admitted afterwards. The web client answers
`channels_left_unschedulable` by showing the returned impact and asking again,
which is how a change since the preview reaches the user.

A removal that cannot take write authority fails with the existing `503`
`schedule_busy`, like any schedule input change.

## Data Model Impact

One migration adds a nullable integer `removed_at` to `media_roots` and to
`media_items`, with the same safe-integer checks as the other timestamps, plus
an index on `media_items.removed_at` for purge.

No foreign key changes. Purge deletes entries, then items, then roots, so the
existing constraints stay the final guard against deleting anything still in
use. `schedule_entries.media_item_id` stays non-null.

## Architecture Boundaries

### ADR 0003 amendment

Interrupting conflicts with ADR 0003's original rule that regeneration begins
at the end of the current program. That rule exists so configuration changes
never _silently_ change what is airing; an interruption the user explicitly
chose is not silent. ADR 0003 was amended on 2026-10-07 to allow it, and the
**Regeneration** entry in `GLOSSARY.md` changed with it.

### Placement

- Removal gets its own server domain, `apps/server/src/catalog-removal/`,
  holding its routes, the impact read, the removal change, and purge. It
  reaches into `media-roots/`, `media-items/`, and `media-collections/` only
  through their existing exports or new narrow ones.
- Removal reuses `applyInputChange`, regeneration, and progress restore. The
  interrupt is a `ScheduleService` capability, because only the schedule
  service writes schedule entries. Removal never writes schedule entries
  itself, apart from purge deleting ended entries.
- Stopping an interrupted channel's worker is the server's job, through the
  existing channel runtime. The schedule service never touches workers, and
  `packages/signal` needs nothing new beyond the `interrupted` stop reason.
- kraziBrain does not change. Removed items leave collections and future
  entries before generation runs, and blocks that play a single removed item
  are refused, so generation never meets a removed item.
- `MediaItemRepository` stops being the scans' read-only view. Its comment
  that scans are the only writer changes in the same change.
- The web client's dialogs, airing choice, and selection are transient desktop
  shell state. The server's response decides every outcome.

### kraziTV check

| Area              | Affected? | Notes                                                                                                                     |
| ----------------- | --------- | ------------------------------------------------------------------------------------------------------------------------- |
| Schedule          | Yes       | Removal regenerates affected channels; interrupt deletes the airing entry; purge deletes ended entries                    |
| Playout timeline  | Yes       | Future items change through regeneration; interrupt replaces the current item                                             |
| Channel state     | Yes       | Unchanged with "finish"; with "interrupt" the current program and offset change at the effective time                     |
| kraziBrain        | No        | Generation never sees a removed item                                                                                      |
| SignalPackager    | Indirect  | Interrupt stops a channel stream worker through the existing stop; a running FFmpeg process reads the file, never the row |
| Provider adapters | Indirect  | Guide output reflects the new schedule; past programs for purged items disappear; interrupted viewers retune              |

## Decisions

Resolved on 2026-12-29:

- **The purge waits ten seconds after a removal.** Each of its transactions
  holds the database connection, and a channel stream worker due to change
  programs waits for it. A worker has eight seconds for that, and a big removal
  can use up most of them, so the purge stays out of the way until they are over.
  A server that stops first, or while a purge runs, purges the rest at its next
  start.

Resolved on 2026-10-07:

- **No timer for the last airing program.** Purge runs after a removal, after scan commits, at startup,
  and when a removed root's path is added again. A timer set for the end of
  the last airing program would change nothing a user can see, because rows
  waiting for purge are hidden from every read and re-adding the path purges
  first. It would add a timer to arm, reset, clear, and test, and one more
  writer that needs write authority. Add one only if something later needs
  waiting rows gone on a schedule.
- **Interrupting disconnects viewers.** Stopping the channel stream worker is
  the only way to switch programs before a boundary today. A switch that keeps
  viewers connected is separate stream worker and FFmpeg work for a later
  spec.
- **Channels left unschedulable warn but do not block.** The preview lists
  them and the user can proceed with **Delete anyway**.

## Acceptance Criteria

Server:

- `POST /catalog-removals/preview` returns the item count, airing channels,
  channels left unschedulable, and affected channels, and writes nothing.
- A removal of a root removes the root and all its items from every catalog
  read in one commit.
- Removed items leave every collection and bucket, and the remaining members'
  positions are contiguous and zero-based in their previous order.
- Every affected channel regenerates once, logged with reason
  `media_removed`. No future entry on any channel, enabled or disabled, points
  at a removed item after the commit.
- With `airing: "finish"` (and by default), the airing entry is unchanged,
  stays readable through the playout queries until it ends, and its worker
  plays it to its scheduled end.
- With `airing: "interrupt"`, the airing entry holding removed media is
  deleted, new entries start at the effective time, progress is restored from
  the deleted entries, and the channel's running worker is stopped with
  reason `interrupted` after the commit. A new tune joins the new program at
  its offset.
- A failed or timed-out interrupt stop is logged, listed in
  `stopFailedChannelIds`, and rolls nothing back. A worker the stop never
  reached moves to the new schedule at the old entry's end; one whose stop
  failed is cleaned up on the next tune, as ADR 0008 defines.
- Without `allowUnschedulable`, a removal that leaves an enabled channel
  without schedulable media writes nothing and returns `409`
  `channels_left_unschedulable` with the impact; with it, the removal
  proceeds.
- A removal with an unknown, already removed, scanning, or block-sourced item
  writes nothing and returns its refusal; checks run in table order.
- Purge deletes a removed item's ended entries and row once no entry holding
  it ends after the purge time, and a removed root once it has no items. It
  runs shortly after a removal, after a scan commit, at startup, and on re-add of a removed
  root's path.
- `POST /media-roots` for a removed root's path succeeds once nothing airs its
  items, and returns `409` `media_root_removal_pending` with `airingUntil`
  while something does.
- A scan that rediscovers a removed item's file returns it to the catalog with
  no collection memberships, bucket places, or collection exclusions, whether or
  not the purge has run.
- A scan job of a root removed before the commit ends in `failed` with
  `media_root_not_found`.
- Removing every item of a 10,000-item root runs a fixed number of catalog
  statements, independent of item count, apart from per-channel regeneration.

Web:

- **Delete…** on a root, or **Delete…** with catalog rows selected, opens
  the dialog and shows the preview.
- The **Now airing** section appears only when removed media is airing, with
  **Let it finish** selected by default.
- The unschedulable warning appears only when the preview lists channels, and
  the button then reads **Delete anyway**.
- A preview refusal shows its message with only **Close**.
- A `channels_left_unschedulable` response keeps the dialog open with the new
  impact.
- Success closes the dialog, refreshes both tables, clears item selection, and
  reports finishing, interrupted, and failed-stop channels.
