# 0024 Planned Off-Air Time Is Derived Coverage

## Status

Accepted on 2026-12-27. Supersedes
[ADR 0014](0014-planned-filler-coverage.md), restating its decisions under the
word **off air**, with its amendments from
[ADR 0015](0015-scheduled-interruption.md) and
[ADR 0022](0022-xmltv-lists-off-air.md) folded in. No decision changes. ADR
0015 and ADR 0022 stand, and still own the detail of cuts and of the XMLTV
listing; where they and the ADRs before this one say filler, read off air.

Like ADR 0014, it amends [ADR 0003](0003-materialized-schedule-entries.md)'s
gap-repair, schedule-revision, regeneration-boundary, and transition
revalidation rules, and the matching revalidation wording in
[ADR 0008](0008-shared-active-channel-stream-workers.md) and the "applies
unchanged" note in [ADR 0009](0009-programming-blocks.md).

Amended on 2026-12-28: a program's end includes its breaks; the program cursor
gains a position within its entry; the regeneration boundary is the end of the
airing entry or off-air interval; and a new schedule revision alone no longer
makes the airing entry's next item stale. Off-air time is unchanged. See
[ADR 0025](0025-breaks-inside-a-schedule-entry.md).

Amended on 2026-12-29: a new schedule revision alone no longer makes prepared
off-air time stale either. It commits while off-air time that ends at the same
instant is airing, since its end is all its card shows. See the 2026-12-29
amendment of [ADR 0008](0008-shared-active-channel-stream-workers.md).

## Context

[Programming spec 0006](../specs/features/002-programming/specs/0006-clock-anchored-blocks.md)
adds **reservations**: exact-start reserved time ranges that ordinary
programming must stop whole before. The time between the last program that
fits and the reservation, and any unused time at the end of an explicit
range, is transmitted as **off-air time**: a black screen reading
**Programming resumes at <time>** with silence. Off-air time is never a guide
program.

ADR 0014 called this filler. The breaks and branding feature needs that word
for a clip type, a short worth watching for itself
([spec 0002](../specs/features/006-breaks-and-branding/specs/0002-clip-types.md)),
and owners already saw the screen's time called **Off air**.

Three ADR 0003 rules assume every transmitted instant has a schedule entry:

- An enabled, schedulable channel with no entry covering the current time
  needs a logged gap repair. Planned off-air time has no entry by design.
- The schedule revision advances when the persisted entry set changes. A
  reservation edit can change planned off-air time without changing any entry,
  for example by moving an explicit end, and a worker's prepared off-air
  interval would then commit under a revision that no longer describes it.
- The playout cursor is a schedule entry ID. Off-air time has none.

## Decision

- **Planned off-air time is coverage, not a gap.** It is derived per
  reservation, whose range is half-open `[startsAt, endsAt)`: the time from
  the end of the last program that starts before the reservation to its first
  program, or to its end when none of its programs fits, and the time from its
  last program to its explicit end. Overlapping or touching intervals merge
  into one. The tail is off-air time whether or not a later entry exists yet.
  An off-air interval with no earlier program starts at the schedule anchor.
  Any other gap is unexplained and reports `schedule_gap`. Generation advances
  coverage to at least each reservation's end, so planned off-air time always
  lies inside coverage.
- **Gap repair fires when coverage has lapsed.** That is how the code has
  always triggered it. An unexplained gap inside coverage reports
  `schedule_gap` and is not repaired; planned off-air time never reports it.
- **Off-air time is derived, never persisted.** kraziBrain derives it from
  entries and reservations read in the same schedule snapshot, with one
  function every playout read uses. An off-air interval's end is its resume
  time: where guide-visible programming next starts. No off-air row, ID, or
  schedule entry exists, so readers of schedule entries never see it.
- **XMLTV lists it as Off air** (ADR 0022). Each planned off-air interval is a
  programme among the channel's programmes in start order, from its start to
  its resume time. Its title is `Off air` and its description is the on-screen
  message, worded in the programming timezone by the same function. It has no
  category, artwork, date, or episode number. The XMLTV route reads the
  intervals the schedule snapshot already derived, so Plex, the Program Guide,
  and what transmits always agree.
- **The playout cursor names a program or an off-air interval.** It is
  `{ kind: "program", scheduleEntryId }` or `{ kind: "off_air", endsAt }`. An
  off-air interval is identified by its end, which is protected while it airs;
  its start can move earlier when purge deletes the ended program before it,
  which changes only the reported start and join offset. An off-air cursor is
  stale when no off-air interval ends at that instant under the current
  derivation, exactly as a program cursor is stale when its entry is gone.
  Transition candidates carry the same cursor, and the transition coordinator
  revalidates the airing playout item, program or off-air interval, where ADR
  0003 and ADR 0008 say entry.
- **The schedule revision counts changes to planned transmission.** Every
  transaction that changes the persisted entry set, ordering, or contents, or
  any input that determines off-air time, advances `scheduleRevision` exactly
  once in the same commit. A reservation create, edit, or delete commits with
  its regeneration in one immediate transaction and advances the revision once
  even when no entry changes. No second counter is added, so the transition
  coordinator's single revision check invalidates stale off-air and program
  preparations alike.
- **An airing off-air interval is protected like an airing entry.** The
  regeneration boundary is the end of the airing playout item, program or
  off-air interval. Routine edits keep an airing interval's content, end, and
  resume time. A reservation edit or delete that would change the airing
  interval's end, or the reservation it leads into, is refused with
  `airing_off_air_conflict`. The only other path is the user's explicit
  interruption, an interrupting reservation, which ends the interval at the
  reservation's start (ADR 0015). That cut is derived in the same snapshot, so
  editing or deleting the interrupting reservation before its start restores
  the interval's end and resume time.
- **Ownership is unchanged.** kraziBrain owns fit, deferral, and off-air
  timing. The server formats the resume message in the programming timezone.
  SignalPackager renders the off-air interval it is given for the airtime it is
  given and never sees a timezone or a reservation. One channel stream worker
  transmits programs and off-air time on one shared signal (ADR 0008).

## Consequences

- Guide windows can contain intentional non-program intervals. The kraziTV
  Program Guide labels them **Off air**, and the Plex guide shows **Off air**
  with the resume time. Plex may badge or record an Off air programme like any
  other; like every kraziTV programme it is marked previously shown.
- Unexplained gaps and stand-ins
  ([ADR 0020](0020-failed-item-stand-in.md)) are still not listed in XMLTV.
- A missing guide entry during planned off-air time never produces
  `schedule_gap` or a gap repair. An unexplained gap inside coverage still
  reports `schedule_gap`, and lapsed coverage is still repaired.
- An off-air interval's start reaches back to the last program before it. When
  that program left the schedule, by purge, interruption, or an earlier gap
  repair, the interval also covers that earlier empty time, which is in the
  past. The guide shows it **Off air** rather than empty.
- Reservation writes always advance the revision, so a worker may discard a
  still-valid preparation after an edit that changed nothing it airs. That
  costs one fresh selection at the boundary and never a wrong commit.
- Every playout read and the transition coordinator read reservations in the
  same snapshot or immediate transaction as entries.
- An off-air interval's identity is its end instant, so concurrent coverage
  requests can never create a duplicate.
- Should off-air time ever need persisted identity, such as clips the user
  selects to fill it, that extension needs a new decision; this ADR reserves
  none.
