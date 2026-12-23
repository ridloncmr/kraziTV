# Combined Collection Criteria

Status: Draft

## Problem

[Spec 0002](0002-automatic-collections.md) lets an automatic collection match
on exactly one thing: one TMDB series, one franchise, one tag, or one genre
(`apps/server/src/media-collections/criteria/collection-criterion.ts`). Owners
describe what a channel plays with several conditions at once.

On 2026-12-22, twelve network-style channels were built on the owner's live
library of about 700 movies and 15,000 files. Their movie blocks read like
this:

| Channel block            | What the owner meant                                                               |
| ------------------------ | ---------------------------------------------------------------------------------- |
| USA weekend blockbusters | Action, not Animation, released 1985–2015, a normal feature runtime, PG-13 or less |
| Sci-Fi Channel movies    | Science Fiction or Horror, not Animation                                           |
| Family afternoon         | Family or Animation, rated G or PG                                                 |
| WB teen movies           | Comedy or Romance, released 1995–2010, PG-13                                       |

None of these could be an automatic collection. About 550 movies were
hand-picked into 13 manual collections by reading title lists, and those
collections never pick up a movie the owner adds later. Broken files had to be
spotted by eye: a 70-minute _Die Hard_ and a 24-minute _The Phantom Menace_
would have fallen out of any collection with a runtime range.

Single genres are too broad to use alone. The library's movie genres include
Adventure 269, Comedy 267, Action 251, Drama 164, Science Fiction 155,
Thriller 135, Family 134, Fantasy 132, Animation 109, and Horror 97, and an
Action collection mixes animated films such as _Spider-Man: Into the
Spider-Verse_ with R-rated thrillers.

## Goals

- An automatic collection's criterion can combine several conditions, all of
  which must hold.
- A condition on tags, genres, or ratings matches any of its values, so
  "Science Fiction or Horror" is one collection, not two that repeat each
  other's members.
- Series, franchise, tag, and genre conditions can be negated: "not
  Animation".
- New conditions: content type, release-year range, runtime range, and
  content rating ([spec 0014](0014-content-ratings.md)).
- Every existing automatic collection keeps its members and order, and every
  recommendation decision keeps its identity.
- Membership stays maintained, excluded, and previewed exactly as spec 0002
  defines.

## Non-goals

- `or` between different conditions, nested groups, or a query language. A
  show or wheel holding several collections already plays any of them.
- Conditions on cast, crew, studio, keywords, or descriptive themes.
- Recommending combined collections. Discovery still suggests only series and
  franchises.
- Equating the movie and TV rating scales.
- Changing how programming consumes a collection, or any playback mode.
- Avoiding repeats across collections that share members.

## Dependencies And Spec Boundary

Extends spec 0002. Supersedes its **Required criteria are one TV series, one
movie franchise, one user tag, or one standard genre** sentence, and narrows
two of its non-goals: a flat list of conditions is still not an arbitrary
query or a nested boolean filter, and a release-year range now covers
"decade". Recommendations, acceptance, exclusions, conversion, maintenance
timing, and unavailable-evidence handling in spec 0002 apply unchanged, with
"the criterion" read as defined here.

The rating condition depends on [spec 0014](0014-content-ratings.md); every
other condition can ship first.

## Decisions

| Question                    | Decision                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| How conditions combine      | All must hold. Values inside one condition match any of them, the rule **Filter media** already uses for its sections.                                             |
| `or` across conditions      | Not offered. A wheel of two collections covers it, and any-of values cover the common case.                                                                        |
| Negation                    | Series, franchise, tag, and genre conditions can say "is not" or "is none of". Ranges, type, and ratings do not need it: their complement is another range or set. |
| Series and franchise values | One identity each, so a one-condition series or franchise criterion stays byte-identical to the recommendation identity it was accepted from.                      |
| Tag and genre values        | A list. Existing `tagId` and `name` fields become one-element `tagIds` and `names` lists in a migration.                                                           |
| Rating condition shape      | A set of scale values, not a ceiling. "Up to PG-13" is ticking G, PG, and PG-13; no cross-scale mapping is needed.                                                 |
| Storage of one condition    | Stored bare, as today's criteria are. Two or more are stored as `{ "kind": "all", "conditions": [...] }`.                                                          |
| Member order                | Episode order when a condition names one series positively; otherwise release order, as tag and genre collections use today.                                       |
| Extras                      | Only a positive tag condition can match an extra, so a runtime or negated condition never pulls bonus featurettes into a channel.                                  |

## User-Facing Behavior

### Creating one

**New automatic collection…** keeps its **Matches** choices **TV series**,
**Movie franchise**, **Tag**, and **Genre**, and adds **Custom**. Choosing
**Custom** shows a list of conditions, starting with one **Genre** row, and
an **Add condition** button. The hint reads:

> Media must meet every condition. Within one condition, any checked value
> counts.

Each row has a condition drop-down, its own controls, and **Remove**:

| Condition           | Controls                                                       | Example                     |
| ------------------- | -------------------------------------------------------------- | --------------------------- |
| **TV series**       | **is** or **is not**, then a series                            | is not _The Simpsons_       |
| **Movie franchise** | **is** or **is not**, then a franchise                         | is not _Fast & Furious_     |
| **Tag**             | **is any of** or **is none of**, then tags with counts         | is none of `Christmas`      |
| **Genre**           | **is any of** or **is none of**, then genres with counts       | is any of Action, Adventure |
| **Type**            | **Movie** or **TV episode**                                    | Movie                       |
| **Released**        | **from** year, **to** year; either may be blank                | from 1985 to 2015           |
| **Runtime**         | **at least** minutes, **at most** minutes; either may be blank | at least 80, at most 150    |
| **Rating**          | Ratings grouped **Movies**, **TV**, and **Not rated**          | G, PG, PG-13                |

The series, franchise, tag, genre, and rating lists are the same lists, with
the same counts, as the four single-kind pickers and **Filter media**. The
preview below the conditions shows the members and count, as today, and
**Create** waits for it. Two **Genre** rows mean both genres: one row with
Action and one with Comedy keeps action comedies only.

The USA weekend blockbusters collection is five rows: Genre is any of Action;
Genre is none of Animation; Released from 1985 to 2015; Runtime at least 80,
at most 150; Rating G, PG, PG-13.

### Reading and changing one

An automatic card and **Collection Properties** show the criterion as one
line, its conditions joined by `; ` in saved order:

| Condition       | Phrase                                                                     |
| --------------- | -------------------------------------------------------------------------- |
| TV series       | `The Office`, or `not The Office`                                          |
| Movie franchise | `Indiana Jones`, or `not Indiana Jones`                                    |
| Tag             | `tagged Christmas or Halloween`, or `not tagged Christmas`                 |
| Genre           | `Action or Adventure`, or `not Animation`                                  |
| Type            | `movies`, or `TV episodes`                                                 |
| Released        | `released 1985–2015`, `released 1985 or later`, `released 2015 or earlier` |
| Runtime         | `80–150 minutes`, `at least 80 minutes`, `at most 150 minutes`             |
| Rating          | `rated G, PG, or PG-13`                                                    |

For example: `Action; not Animation; movies; released 1985–2015; 80–150
minutes; rated G, PG, or PG-13`.

**Change criterion…** opens the same choices. A **Custom** collection opens
with its conditions. A single-kind collection switched to **Custom** starts
with its one condition as the first row. Exclusions stay, as today.

### Collection type

The **Collection type** filter gains **Custom**, listed after **Genre**. A
collection's type is the kind of its one condition when that is a positive
series, franchise, tag, or genre condition; any other criterion is **Custom**.
A collection made with **Custom** but holding one positive genre condition is
therefore a **Genre** collection, the same as one made with **Genre**.

## Technical Behavior

### Criterion shape

```ts
type Condition =
  | { kind: "series"; tmdbId: number; not?: true }
  | { kind: "franchise"; tmdbId: number; not?: true }
  | { kind: "tag"; tagIds: string[]; not?: true }
  | { kind: "genre"; names: string[]; not?: true }
  | { kind: "contentType"; type: "movie" | "episode" }
  | { kind: "releaseYear"; from?: number; to?: number }
  | { kind: "runtime"; minMinutes?: number; maxMinutes?: number }
  | { kind: "rating"; ratings: ContentRating[] };

type CollectionCriterion = Condition | { kind: "all"; conditions: Condition[] };
```

`collectionCriterionSchema` validates request bodies and stored rows alike, as
today, and rejects:

- an empty value list, or more than 50 values in one list;
- a range with neither bound, a bound that is not a positive integer, or
  `from` greater than `to`;
- `not` other than `true`, or on a kind that cannot be negated;
- more than one positive series, more than one positive franchise, or more
  than one content-type, release-year, runtime, or rating condition, since
  each such pair is empty or redundant;
- `all` with no conditions, a nested `all`, or more than 20 conditions.

### Canonical JSON

`criterionKey` keeps its role: the stored text, and a recommendation's
identity, so equal criteria always store equal text.

1. Each condition is written with fixed key order: `kind`, its value fields
   in the order above, then `not` only when true. Absent range bounds are
   omitted.
2. Value lists are deduplicated and sorted: tag IDs and genre names by exact
   comparison, ratings in scale order.
3. Identical conditions are merged. The rest are sorted by their own
   canonical JSON.
4. One remaining condition is written bare. Two or more are written as
   `{"kind":"all","conditions":[...]}`.

A one-condition series or franchise criterion, the only kinds discovery
recommends, produces exactly today's text, so every row in
`collection_recommendation_decisions` keeps matching. The API accepts `all`
with one condition, so the editor can always send `all`; it is stored and
returned bare.

### Matching

`matchMembership` and `knownMatch` (`criteria/match-criterion.ts`) evaluate
every condition against an item's effective facts, which
`readMatchableItems` reads through the same precedence as Media Library.
`MatchableItem` gains the item's content type and content rating.

| Condition | Reads                                                     | When the item's TMDB data expired |
| --------- | --------------------------------------------------------- | --------------------------------- |
| Series    | Effective series identity                                 | Unknown, as today                 |
| Franchise | Franchise identity                                        | Unknown, as today                 |
| Tag       | The owner's tags                                          | Known                             |
| Genre     | Genres                                                    | Unknown, as today                 |
| Type      | Content type, kept at expiry                              | Known                             |
| Released  | Year of the effective release date; an episode's air date | Known if corrected, else unknown  |
| Runtime   | Probed duration in whole minutes, rounded down; inclusive | Known                             |
| Rating    | Effective content rating                                  | Known if corrected, else unknown  |

- Outside expiry, a missing fact, such as no release date or a failed
  probe's null duration, is a confirmed mismatch, never unknown.
- `not` inverts a known result; unknown stays unknown.
- For an extra, every condition except a positive tag condition is false.
- Conditions combine as follows: any known mismatch means no match; else any
  unknown means unknown; else a match. An unknown item follows spec 0002: a
  current member stays, a non-member is not added, and maintenance reports
  itself incomplete.

So a 70-minute _Die Hard_ is a confirmed mismatch of an 80-minute runtime
floor even while its genres have expired.

### Order

`matchMembership` sorts members in episode order when the criterion holds a
positive series condition, and in release order otherwise. Both orders and
their tie-breaks are unchanged from spec 0002.

### Maintenance

Nothing new triggers maintenance. Every fact a condition reads already
requests a pass when it commits: a scan (probed durations), a lookup retry, a
match choice, track mapping, a correction, a tag change, a refresh (ratings
and release dates), and catalog removal. Each pass reconciles every automatic
collection from committed facts through the existing schedule input-change
boundary, and a no-op pass regenerates nothing.

### Labels and lists

`labelCriteria` (`persistence/criterion-labels.ts`) builds the one-line label
above for every criterion, naming series, franchises, and tags by the rules it
uses today. The picker endpoints are unchanged, and spec 0014 adds
`GET /media-collections/ratings`. `POST /media-collections`,
`PATCH /media-collections/:id`, and `POST /media-collections/previews` keep
their bodies and accept the wider criterion.

## Data Model Impact

- No new tables or columns. `media_collections.criterion` holds the wider
  JSON; its check, a JSON object, is unchanged.
- A migration rewrites stored criteria: `{"kind":"genre","name":X}` becomes
  `{"kind":"genre","names":[X]}`, and `{"kind":"tag","tagId":X}` becomes
  `{"kind":"tag","tagIds":[X]}`. Series and franchise rows are untouched.
  Recommendation decisions only ever hold series and franchise criteria, so
  none change.
- The browser's `CollectionCriterion` and `CollectionType` contracts widen to
  match.

## Architecture Boundaries

| Area              | Impact                                                                            |
| ----------------- | --------------------------------------------------------------------------------- |
| Schedule          | Membership changes regenerate through existing maintenance, never the airing item |
| Playout timeline  | None; follows schedule entries                                                    |
| Channel state     | None                                                                              |
| kraziBrain        | None; it consumes ordinary ordered collections and never reads criteria           |
| SignalPackager    | None                                                                              |
| Provider adapters | None                                                                              |

The server's media-collections domain owns the criterion shape, matching,
labels, and the migration. The web app owns the **Custom** editor and the
**Custom** collection type, and never matches media itself.

**ADR check.** No accepted ADR conflicts. ADR 0006 anticipated query-based
collections "without changing the media root model", and ADR 0009 requires
only that a collection, however built, is consumed as an ordered list of media
items, which maintenance still materializes.

## Documentation Impact

In the implementing change:

- `GLOSSARY.md`: reword **Collection criterion** and **Collection type**; add
  **Criterion condition**.
- Spec 0002: add a superseded-by note to its **Required criteria** sentence
  and to the non-goals this spec narrows.
- `wiki/Collections.md`: add **Custom** to **Two kinds** and **Make one
  yourself**, with the USA weekend example, and add **Custom** to
  **Collection types**, with refreshed screenshots from the demo library.
- Add a plan ticket with its `**Status**` block, then run
  `npm run plan:status`.

## Open Questions

- Should the **Rating** condition offer shortcuts such as **Up to PG-13 /
  TV-14**, which only tick boxes?
- Should **Filter media** offer **Save as automatic collection…**, turning
  its series, franchise, genre, tag, rating, and type sections into a
  **Custom** criterion?

## Acceptance Criteria

- Every existing automatic collection reads back after the migration with the
  same members, order, exclusions, and collection type.
- A one-condition series or franchise criterion's `criterionKey` equals
  today's text, and existing recommendation decisions still apply.
- Equal criteria sent with conditions or values in any order, or with
  duplicates, store identical text; one condition sent inside `all` is stored
  bare.
- The schema rejects each invalid shape listed above, for request bodies and
  stored rows alike; an unreadable stored row breaks no other collection.
- "Genre is any of Science Fiction, Horror; Genre is none of Animation"
  includes a live-action horror film and excludes an animated science-fiction
  film.
- Two genre conditions require both genres.
- A runtime range excludes a matching film whose probed duration falls
  outside it, including while its TMDB data has expired, and a rescan that
  changes the duration updates membership.
- A rating condition includes only items whose effective rating is one of its
  values; an item with no rating never matches.
- An item whose TMDB data expired and that no condition rules out is kept if
  already a member, not added otherwise, and the collection reports
  incomplete maintenance.
- An extra joins a criterion only through a positive tag condition it carries.
- A criterion with a positive series condition orders members by season and
  episode; every other criterion orders by release.
- Exclusions, previews, conversion to manual, and **Change criterion…**
  behave for combined criteria as spec 0002 requires.
- The card and **Collection Properties** show the one-line label; the
  **Collection type** filter lists **Custom** and places each collection as
  defined above.
- A maintenance pass that changes no membership leaves the schedule
  unchanged.
