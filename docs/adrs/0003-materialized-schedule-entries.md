# 0003 Materialized Schedule Entries

## Status

Accepted. Amended on 2026-10-07: a user may explicitly choose to interrupt
what is airing as part of an administrative change; kraziTV never interrupts
on its own.

Amended on 2026-10-16: planned filler before and inside a reservation is
coverage, not a gap; gap repair fires when coverage lapses; the schedule
revision counts every change to planned transmission, including a reservation
change that changes no entry; and where the regeneration boundary and
transition revalidation below say entry, they mean the airing or candidate
playout item, program or filler. See
[ADR 0014](0014-planned-filler-coverage.md).

Amended on 2026-10-16: an interruption may also be a reservation the owner
marks as interrupting, which cuts the airing item at the reservation's start,
now or later, without deleting its entry or stopping the stream worker. See
[ADR 0015](0015-scheduled-interruption.md).

Amended on 2026-12-28: an entry owns its breaks, and its end includes them. One
entry expands into several playout items, regeneration begins at the end of the
airing entry, breaks included, and a transition revalidates the entry and the
item's position in it, so a new revision alone does not make the airing entry's
next item stale. See [ADR 0025](0025-breaks-inside-a-schedule-entry.md).

Amended on 2026-12-29: a transition revalidates the candidate item alone, never
the schedule revision. Among the first 500 entries a regeneration writes, which
always hold the next program, one that airs the same file at the same time keeps
the ID of the entry it replaces. Later entries get new IDs. So a preparation is
stale only when its item is gone, was replaced, or ends elsewhere. See the
2026-12-29 amendment of
[ADR 0008](0008-shared-active-channel-stream-workers.md).

Amended on 2026-12-31: on a channel that airs breaks, which is stored fewer
entries at a time, it is the first 40 entries that can keep their IDs. They still
always hold the next program. An input change to many channels commits with the
regeneration of the first few, and marks the rest, which are regenerated right
after, or by whatever generates for them next. An interruption waiting that way
names the entry the user chose to stop, and stops only that one: once another
program airs, the channel regenerates from its end as after any change.

## Context

kraziTV's guide, derived playout timeline, channel state, and stream selection must resolve consistently from the same guide-visible programming. These remain distinct domain concepts, but they cannot disagree about which scheduled program applies at a given time. Regenerating schedule windows on demand can make overlapping queries disagree, especially once random playback is supported.

For example, a request for 12:00-18:00 and a later request for 15:00-21:00 must return the same programming in the overlapping period.

## Decision

kraziTV will persist generated `ScheduleEntry` records.

Schedule generation will extend a future horizon for enabled channels. Persisted entries are the authority for guide output and the shared scheduling input from which kraziBrain derives the playout timeline and channel state. Stream selection uses that derived channel state.

Configuration changes must not silently change what is currently airing. Regeneration begins at the current program end. When nothing is airing, it begins at the current UTC Unix epoch millisecond and replaces future entries from that boundary. Initial generation begins at the persisted schedule anchor.

A user may explicitly choose to interrupt what is airing as part of an
administrative change, such as removing the media it plays. kraziTV then
deletes the airing entry, regenerates from the current UTC Unix epoch
millisecond, and stops the channel's stream worker so viewers tune in to the
new schedule. Because the user chose it, the change is not silent. kraziTV
never chooses to interrupt on its own, and every other regeneration still
begins at the current program end. See
[spec 0010](../specs/features/001-mvp/specs/0010-catalog-removal.md).

Horizon maintenance extends schedules without replacing entries in already-covered windows. It runs when the server starts, when a channel becomes enabled or its scheduling inputs change, after a catalog scan makes a channel schedulable, and before guide, channel-state, or stream requests that require coverage. An enabled, schedulable channel with no entry covering the current time requires an explicit, logged gap repair before normal horizon extension continues. Planned filler is coverage, not such a gap ([ADR 0014](0014-planned-filler-coverage.md)).

Catalog availability changes do not rewrite published schedule entries. Channel-state lookup reports unavailable media explicitly instead of silently selecting a replacement.

Every mutation of a channel's materialized schedule runs in one SQLite write
transaction. The transaction acquires database write authority before reading
the schedule and `ChannelScheduleState`, re-evaluates the required work, and
atomically commits entry changes with state such as `lastGeneratedThrough` and
`nextSequenceNumber`. `ChannelScheduleState` also stores a monotonic
`scheduleRevision`. Every transaction that changes the persisted entry set,
ordering, or contents, or an input that determines planned filler such as a
reservation ([ADR 0014](0014-planned-filler-coverage.md)), increments the
revision exactly once in the same commit; a no-op coverage check does not
increment it. Concurrent requests must serialize
through the database; an in-process lock alone is insufficient.

With the selected Kysely `SqliteDialect`, schedule mutations use the
project-owned, connection-pinned immediate-transaction helper defined by ADR 0004. The helper executes `BEGIN IMMEDIATE` before reading the schedule or
`ChannelScheduleState`; ordinary Kysely `db.transaction()` is deferred on
SQLite and does not satisfy this invariant. Failure to acquire write authority
must retry the entire mutation from fresh state or return a retryable error.

Derived channel-state and playout selections carry the revision from the same
consistent snapshot as their source schedule entries. Their persistence adapter
reads the revision first and every contributing schedule, channel, and catalog
row afterward through one connection-pinned Kysely read transaction. It passes
only the completed typed projection to domain code and never mixes queries on
the transaction object with queries on the root database handle. A required
horizon extension or gap repair runs separately as a write, followed by a full
snapshot retry; the read transaction is never upgraded into a mutation.

Active channel stream workers may prefetch and prepare future selections, but
those preparations are revocable and limited to one prepared-next item. At or
after a scheduled boundary, a worker delegates to an injected
`TransitionCoordinator`. The production persistence adapter uses the same
connection-pinned immediate-transaction helper as schedule mutation, revalidates
the entry and current persisted revision, and synchronously invokes the prepared
SignalPackager commit before releasing write authority. `ChannelWorker` does not
depend on SQLite or Kysely. That commit is the point at which the item becomes
irrevocable. A regeneration transaction that commits first invalidates the stale
preparation; a transition that commits first makes the entry current, so later
regeneration preserves it through its scheduled end unless the user
interrupts it.

The database enforces a unique `(channelId, sequenceNumber)` constraint and one
schedule-state row per channel. Indexes on `(channelId, startsAt)` and
`(channelId, endsAt)` support overlap, current-entry, and horizon queries.

## Consequences

- Guide responses remain stable across restarts and overlapping API requests.
- The playout timeline, channel state, and stream output can resolve from the same schedule entries Plex sees without collapsing those concepts into the schedule.
- Schedule regeneration needs explicit policy and logging.
- Schedule mutation failures roll back both materialized entries and their
  associated schedule state.
- Concurrent schedule requests cannot reserve the same sequence number or commit
  overlapping extensions from stale state.
- Multi-connection integration tests prove that schedule mutations acquire
  SQLite write authority before their first domain read.
- Multi-connection integration tests also interleave regeneration with a paused
  channel-state read and prove that revision and source rows never come from
  different committed schedule versions.
- Active stream workers cannot treat prefetched future programming as
  authoritative after the materialized schedule revision changes.
- Schedule regeneration and broadcast transition commitment have a deterministic
  order at the SQLite write-authority boundary.
- Following-item commits briefly acquire SQLite write authority even though they
  do not change the materialized schedule; the synchronous commit keeps that
  coordination window bounded.
- The database carries schedule data, not only channel configuration and media catalog data.
