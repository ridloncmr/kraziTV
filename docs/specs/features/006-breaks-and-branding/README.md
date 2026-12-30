# Breaks And Branding Feature

Status: In Development

This feature makes a channel feel like television between and inside its
shows: commercials at natural breaks, bumpers, promos, station
identification, filler, infomercials overnight, and a station bug in the
corner. The owner puts clips in folders and assigns them to a channel.
kraziTV finds the natural breaks in each show, fills them, and steers the
channel back toward the half hour. It is planned for 2.0.

Break detection is the reason kraziTV exists: other schedulers can only put
commercials before and after a file that has no chapter marks. It is built
first, and it is measured rather than assumed.

## What Each Thing Is

| Kind            | What it is                                 | Typical length | Where it airs                                            |
| --------------- | ------------------------------------------ | -------------- | -------------------------------------------------------- |
| **Commercial**  | An ad for a product                        | 15–60 s        | In breaks; most of a break's time                        |
| **Promo**       | An ad for the channel's own upcoming shows | 10–30 s        | Last thing before the show, or its bumper, returns       |
| **Bumper**      | "We'll be right back", "And now back to"   | 3–10 s         | First and last thing in a mid-show break                 |
| **Station ID**  | "You're watching kraziTV 69"               | 5–15 s         | Between shows, near the top of the hour                  |
| **Filler**      | A short worth watching for itself          | 1–10 min       | Between shows, when the gap is too long for commercials  |
| **Infomercial** | A paid program                             | About 28 min   | In the channel's infomercial window; listed in the guide |

## Decisions

Agreed with the owner on 2026-12-25; 15 to 20 on 2026-12-26; 21 to
40 on 2026-12-27.

| #   | Decision                                                                                                                                | Why                                                                                                       |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | Clips use the normal flow: add a folder, scan it, give it a type, build collections from it.                                            | One way to bring in media, and "kid-friendly ads" is just a collection.                                   |
| 2   | Each channel has six buckets, Infomercials included, in one place. A bucket is on when it holds something; there is no separate switch. | A kids' channel can have promos and no commercials without a grid of toggles.                             |
| 3   | A picker starts filtered to its bucket's type but accepts anything.                                                                     | No point in restricting what the owner airs.                                                              |
| 4   | Commercials interrupt shows by default.                                                                                                 | Only putting them between shows makes one very long break.                                                |
| 5   | Two shows never have more than one break between them.                                                                                  | An "after" break plus a "before" break doubles up.                                                        |
| 6   | Break detection is its own scan, separate from the catalog scan.                                                                        | It takes far longer than a probe.                                                                         |
| 7   | A badly placed break is worse than none. A show with no trusted break point plays whole.                                                | One cut mid-sentence costs more than an ad earns.                                                         |
| 8   | The owner can add, move, and remove break points, and their edits always win.                                                           | Detection will be wrong sometimes.                                                                        |
| 9   | Lining up with the clock is a choice of **Every show**, **Every couple of hours** (default), or **Never**.                              | Filling every half hour needs about 8 minutes of ads per sitcom. Lining up every few shows needs about 2. |
| 10  | A late channel corrects itself gradually, and never by one giant ad block outside the infomercial window.                               | Real channels run a little late too.                                                                      |
| 11  | Movies get mid-show breaks and their own ad amount and placement.                                                                       | Movie lengths vary too much for the clock to choose.                                                      |
| 12  | A movie's ad amount wins over the clock.                                                                                                | An 85-minute movie should not get 35 minutes of ads to reach two hours.                                   |
| 13  | Promos are generated, and advertise only their own channel.                                                                             | Nobody should have to handcraft them. Cross-channel promos can come later.                                |
| 14  | **Make them for me** builds bumpers, promos, and station IDs from built-in calm videos, the station's logo, and its text.               | A new owner gets branding without editing video.                                                          |
| 15  | The break scan is visible: what is running, done, and next, and when it will finish.                                                    | It can take days, and silence looks like a fault.                                                         |
| 16  | New files are checked by themselves, and a checked file is marked and not checked again.                                                | Nobody should have to remember to run it.                                                                 |
| 17  | The owner is told up front that it takes a long time and uses the processor.                                                            | It is a fair trade only if they know about it.                                                            |
| 18  | **Pause** is the only control over the scan's processor use.                                                                            | A speed setting can wait until someone needs one.                                                         |
| 19  | A file that fails its break scan is tried once more by itself, then left for the owner.                                                 | Things fall through the cracks, but a bad file should not be tried forever.                               |
| 20  | On screen, "scan" means only reading media folders. This job is always "finding breaks".                                                | An owner who just scanned should never think they must do it again.                                       |
| 21  | A show or movie with enough chapter marks is not checked unless the owner asks. Its marks are used as breaks.                           | Checking takes a long time, and those files already say where they pause or change scene.                 |
| 22  | Finding breaks is watched and reviewed in its own desktop program, **Break Finder**.                                                    | The work can run for days, and needs one place for progress and review.                                   |
| 23  | Extras are suggested as filler and wait for the owner to accept.                                                                        | Trailers and deleted scenes often make poor filler.                                                       |
| 24  | Anything in a bucket may have its own hours, such as 10 PM–4 AM.                                                                        | Late-night ads should stay off during the day.                                                            |
| 25  | A collection made from a folder picks up new files after a scan.                                                                        | Nobody should have to add each new ad by hand.                                                            |
| 26  | Channel templates do not fill buckets in 2.0.                                                                                           | A template cannot know which clips the owner has.                                                         |
| 27  | A clip's volume is matched to the show around it, or to a typical loudness when the show's is unknown.                                  | Ads should not blast.                                                                                     |
| 28  | Movies default to **Light**, **Throughout**.                                                                                            | A few short breaks at natural points suit most movies.                                                    |
| 29  | Newly found break points are used as the schedule extends, and never rebuild it.                                                        | Checking can run for days, and the guide should not keep changing.                                        |
| 30  | Specials get no breaks inside them in 2.0.                                                                                              | Their times are a promise, and this can come later.                                                       |
| 31  | The infomercial window wins over the channel's rules, and the Breaks tab names any rule it replaces.                                    | The window is the more specific choice, but it should never be a surprise.                                |
| 32  | The infomercial window is every day in 2.0.                                                                                             | Choosing days can wait until someone needs it.                                                            |
| 33  | The station bug shows over shows and infomercials, and hides over everything else.                                                      | Many real channels do the same.                                                                           |
| 34  | A changed logo or bug shows from the next item.                                                                                         | Nobody's stream should be interrupted for it.                                                             |
| 35  | kraziTV ships about five calm video loops and two or three music beds, at most 50 MB together.                                          | Enough to choose from, and the Docker image stays small.                                                  |
| 36  | Generated clips have music unless the owner turns it off.                                                                               | Silence sounds like a fault.                                                                              |
| 37  | A break holds a promo's 15 seconds first and chooses the show later.                                                                    | The schedule may not reach far enough ahead yet, and nothing should move when it does.                    |
| 38  | Each show has **Promote this show**, on by default.                                                                                     | The owner may not want every show advertised, and its settings already have a place for it.               |
| 39  | A channel's promos play scene sound, built-in music, the owner's music, or nothing.                                                     | The same choice bumpers have, plus the scene itself.                                                      |
| 40  | The station logo is the channel's icon in the guide Plex reads.                                                                         | A channel should be recognizable in Plex's own list too.                                                  |

## Related Specs

Spec status appears only in each spec's own `Status:` line.

| Spec                                                              | Capability                                                                    |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [0001 — Break Detection](specs/0001-break-detection.md)           | Find, watch, preview, and correct the natural break points in each show       |
| [0002 — Clip Types](specs/0002-clip-types.md)                     | Browse media by folder, and tell commercials, filler, and the rest from shows |
| [0003 — Channel Buckets](specs/0003-channel-buckets.md)           | Assign clips to a channel, one bucket per type                                |
| [0004 — Breaks And The Clock](specs/0004-breaks-and-the-clock.md) | Decide how much, where, and what airs in breaks, and line up the half hour    |
| [0005 — Infomercial Window](specs/0005-infomercial-window.md)     | Overnight infomercials and the long catch-up block                            |
| [0006 — Station Branding](specs/0006-station-branding.md)         | The station logo, the bug, and generated bumpers and station IDs              |
| [0007 — Generated Promos](specs/0007-generated-promos.md)         | Promos made from the channel's own upcoming schedule                          |

## Dependency Shape

```text
0001 break detection ----------------------+
                                           +-> 0004 breaks and the clock -> 0005 infomercial window
0002 clip types -> 0003 channel buckets ---+
0006 station branding (needs 0003) -> 0007 generated promos (also needs 0004)
```

0002's folder view is built on its own, before 0001 adds **Find breaks** to its
menus. The rest of 0002 does not block 0001.

0001 is the riskiest and comes first. It is useful alone: an owner can see
and correct break points before any commercial airs.

## Settled Before Implementation

- **An ADR for breaks inside a schedule entry.** Today one entry becomes one
  program playout item. [ADR 0003](../../../adrs/0003-materialized-schedule-entries.md),
  [ADR 0024](../../../adrs/0024-planned-off-air-coverage.md), and
  [ADR 0015](../../../adrs/0015-scheduled-interruption.md) all rest on that.
  [ADR 0025](../../../adrs/0025-breaks-inside-a-schedule-entry.md) changes it.
- **A splice spike.** A break puts a splice every 15 to 60 seconds, often
  between a widescreen HD show and a 4:3 SD ad. Browsers have already needed a
  workaround for picture-size changes
  ([ADR 0021](../../../adrs/0021-continuous-splice-timestamps.md)).
  [The spike](../../../knowledge_base/break-splice-spike.md) found that each clip
  can be its own FFmpeg process.
- **The word "filler".** It meant the **Programming resumes at** screen.
  [Spec 0002](specs/0002-clip-types.md) renames that to off air.

## Out Of Scope For 2.0

- Splitting a compilation of commercials into single clips. One file is one clip.
- Promos for other channels.
- Downloading or bundling commercials.
- Skipping or removing commercials already recorded into a file.
