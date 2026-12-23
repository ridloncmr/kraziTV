# Content Ratings

Status: Draft

## Problem

kraziTV knows nothing about whether a film or show suits the hour it airs.
`content_facts` holds content type, title, release date, genres, franchise,
series fields, description, and poster
(`apps/server/src/database/schema/content-facts-table.ts`), but no rating.

On 2026-12-22, twelve network-style channels (USA, HBO, AMC, Sci-Fi, ESPN, and
others) were built on the owner's library of about 700 movies and 15,000
files. Real cable networks air edited R films in prime time, but their kids'
hours and family channels never air R or TV-MA programs. kraziTV could not keep
R-rated films out of daytime blocks or build a Fox Kids–style channel from
ratings, because no rating existed to choose by. The only workaround was
reading title lists and remembering which films were rated what.

TMDB already holds the answer. Each movie lists its certification per country
in `release_dates`, and each series lists its rating per country in
`content_ratings`.

## Goals

- Store each matched media item's US content rating from TMDB.
- Show it in Media Library's **Media details**, filter by it in **Filter
  media**, and let the owner correct it.
- Fill ratings for items matched before this spec without a new scan, lookup
  retry, or owner action.
- Let programming use ratings in exactly one place: a collection criterion
  condition ([spec 0015](0015-combined-collection-criteria.md)).

## Non-goals

- Rating systems of other countries, or a server setting choosing one.
- Per-episode ratings. TMDB rates series, not episodes.
- Content descriptors such as `L`, `S`, or `V`, or TMDB's adult flag.
- A rating filter on a show, wheel, rule, or channel.
- Equating the movie and TV scales, such as treating TV-14 as PG-13.
- Showing ratings in XMLTV, the Program Guide, or the TV program (see Open
  Questions).
- Parental controls or blocking playback.

## Dependencies And Spec Boundary

Extends [spec 0001](0001-metadata-enrichment.md): a content rating is one more
normalized fact, fetched, refreshed, expired, and corrected under spec 0001's
provider, six-month cache, and correction rules. [Spec 0015](0015-combined-collection-criteria.md)
owns the rating condition that lets programming use it. This spec delivers
storage, display, filtering, and correction on its own.

## Decisions

| Question                          | Decision                                                                                                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which country                     | The United States only. Saved criteria and corrections name values on one scale, so a country setting would invalidate them when changed. Another country needs its own spec. |
| Where programming uses the rating | Only as a collection criterion condition. A show- or rule-level filter would make kraziBrain read content facts and choose members, which ADR 0009 keeps out of programming.  |
| Episodes                          | Each episode stores its series' rating. TMDB has no episode ratings.                                                                                                          |
| No US rating, or TMDB lists `NR`  | Stored as `NR`, shown **Not rated**. A matched item always has a rating once fetched.                                                                                         |
| An item with no TMDB facts        | No rating (null). It shows no **Rating** row and matches no rating filter or condition.                                                                                       |
| Correctable                       | Yes, per item, like title or year. A correction wins over TMDB until cleared and never expires.                                                                               |
| How older matches get a rating    | The background metadata refresh treats a matched item with no rating as due once. No new job, dialog, or TMDB path.                                                           |
| Extra TMDB calls                  | None. Details requests add `append_to_response`, which TMDB answers in the same request.                                                                                      |

## User-Facing Behavior

### The scale

The **content rating** is one value from a fixed scale, in this order:

| Scale  | Values, least to most restricted       |
| ------ | -------------------------------------- |
| Movies | G, PG, PG-13, R, NC-17                 |
| TV     | TV-Y, TV-Y7, TV-G, TV-PG, TV-14, TV-MA |
| Either | NR, shown **Not rated**                |

Every list of ratings, in any dialog, uses this order.

### Media details

**Media details** shows a **Rating** row after **Genres**: `PG-13`, `TV-MA`,
or `Not rated`. An item with no TMDB facts and no correction has no row. A
corrected rating is marked as the owner's, like a corrected title. An episode
shows its series' rating.

### Correct details

**Correct details…** gains a **Rating** drop-down after **Year**. It starts at
what the item shows. Its first choice, **Use TMDB's rating**, clears a
correction; the others are every value on the scale. As with other fields,
only a changed rating is sent. A correction applies to that one file; rating a
whole series means correcting each episode (see Open Questions).

### Filter media

**Filter media** gains a **Rating** section listing each rating that cataloged
items have, in scale order, read from the same list the rating condition is
chosen from. Like **Genre**, checking several keeps items with any of them,
and an item whose TMDB data expired matches no rating unless the owner
corrected it. **Add from catalog** in a manual collection offers the same
section, so a manual collection can be built from ratings too.

### Programming

The owner uses a rating through a collection: for example, an automatic
collection of Action movies rated G, PG, or PG-13 for a daytime rule, and
another of Action movies rated R for nights. [Spec 0015](0015-combined-collection-criteria.md)
defines that condition.

## Technical Behavior

### Fetching

`packages/media` remains the only TMDB caller (ADR 0013).

- `TmdbClient.movieDetails` requests `/movie/{id}?append_to_response=release_dates`,
  and `seriesDetails` requests `/tv/{id}?append_to_response=content_ratings`.
  Every caller already goes through these two methods:
  `metadata-matching/look-up-movie.ts`, `look-up-episodes.ts`, and
  `look-up-runtime.ts`. The appended data adds no request to the shared queue.
- `readMovieDetails` reads `release_dates.results`, keeps the entry whose
  `iso_3166_1` is `US`, and picks one certification:
  1. Ignore empty certifications and any value not on the scale.
  2. Prefer a rated value over `NR`, so an unrated home-video cut never hides
     the theatrical R.
  3. Prefer release type 3 (theatrical), then 2 (limited), 1 (premiere), 4
     (digital), 5 (physical), 6 (TV).
  4. Then the earliest `release_date`, then the more restricted value.
  5. With nothing left, the rating is `NR`.
- `readSeriesDetails` reads `content_ratings.results`, keeps the `US` entry's
  `rating` when it is on the scale, else `NR`.
- `TmdbMovie` and `TmdbSeries` gain `contentRating`. A body missing the
  appended object reads as `NR`, never as an unreadable response, so a TMDB
  change to the appended data never fails a lookup.
- The implementing ticket records real TMDB bodies as fixtures in
  `packages/media/src/testing/` for at least one movie with several US
  releases and one series.

### Storing, refreshing, and expiry

- `contentFactsOf` (`apps/server/src/content-metadata/persistence/match-rows.ts`)
  writes `content_rating` from the movie, or from the series for every
  episode. A scan, a lookup retry, a match choice, track mapping, and a
  refresh all store it this way.
- Expiry drops `content_rating` with the other provider facts
  (`EXPIRED_FACTS` in `refresh/refresh-writes.ts`).
- **Backfill.** `readDueRefreshes` (`refresh/due-refreshes.ts`) also selects a
  matched item whose `content_rating` is null, whose facts have not expired,
  and whose last refresh did not fail. A refresh stores a rating, at least
  `NR`, so each item is selected once. A failed one waits for its ordinary
  five-month refresh. The first refresh check after upgrading refetches every
  matched movie and series, about one call per movie, series, and season,
  through the shared queue and oldest first like any refresh. This restarts
  those items' six months, which is harmless.

### Effective rating

`effectiveMetadata` (`apps/server/src/media-items/persistence/effective-metadata.ts`)
returns `contentRating`: the correction, else the stored fact, else null.
`CorrectableField` gains `contentRating`. The correction route accepts a scale
value, or null to clear. `CatalogFilter` gains `ratings`, read like `genres`.
`GET /media-collections/ratings` lists each rating cataloged items have, with
its item count, in scale order, counted where a criterion would include it,
like `GET /media-collections/genres`.

## Data Model Impact

- `content_facts.content_rating`: nullable text, checked against the scale.
  Null until fetched, and after expiry.
- `metadata_corrections.content_rating`: nullable text, checked against the
  scale. Null means uncorrected.
- No new tables. The migration adds both columns as null, so existing items
  read as unrated until the backfill refresh fills them.
- API: `ContentMetadata.contentRating` is a scale value or null.

## Architecture Boundaries

| Area              | Impact                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------- |
| Schedule          | None directly; a rating change reaches programming only through a criterion's maintenance |
| Playout timeline  | None                                                                                      |
| Channel state     | None                                                                                      |
| kraziBrain        | None; it never reads ratings                                                              |
| SignalPackager    | None                                                                                      |
| Provider adapters | None; XMLTV is unchanged (see Open Questions)                                             |

`packages/media` reads ratings from TMDB. The server stores, refreshes,
expires, corrects, and filters them. The web app shows, corrects, and filters
them.

**ADR check.** No accepted ADR conflicts. ADR 0013 holds: only `packages/media`
calls TMDB, and `append_to_response` is a fixed parameter, not catalog data.
ADR 0009 holds because programming never filters by rating; the rejected
show- or rule-level filter would have needed an ADR 0009 amendment.

## Documentation Impact

In the implementing change:

- `GLOSSARY.md`: add **Content rating**; add content rating to **Correction**'s
  list of fields.
- Spec 0001: add a **Content rating** row to **Normalized Facts** that links
  here, and add it to the facts **Expiry** drops.
- `wiki/Media-Library.md`: the **Rating** row in **Details**, the **Rating**
  field in **Correct details**, and the **Rating** filter section, with
  refreshed screenshots from the demo library.
- Add a plan ticket with its `**Status**` block, then run
  `npm run plan:status`.

## Open Questions

- Should XMLTV emit `<rating system="MPAA">` (or `VCHIP` for TV), so Plex's
  guide shows ratings? It is a small provider-adapter change, kept out of
  this spec.
- Should the Program Guide and the TV program's info bar show the rating?
- Should Media Library offer correcting a whole series' rating at once, as
  **Map tracks to episodes** works on a folder?

## Acceptance Criteria

- A movie lookup stores the US certification by the release-type preference
  above; a movie whose only US releases are `NR` and `R` stores `R`.
- A movie or series with no US rating stores `NR` and shows **Not rated**.
- Every episode of a series stores the series' US rating.
- A lookup or refresh makes no more TMDB requests than before this spec.
- A response without the appended object still matches, with `NR`.
- After upgrading, the next refresh check fills ratings for matched items
  without one; an item whose refresh fails is not selected again until its
  five-month refresh.
- Expiry drops a TMDB rating; a corrected rating survives expiry.
- **Media details** shows **Rating** for rated items, marked when corrected,
  and no row for items with no rating.
- **Correct details…** sets and clears a rating; a scan, retry, or refresh
  never changes a corrected rating.
- **Filter media**'s **Rating** section lists only ratings in use, in scale
  order, and its counts equal what a rating condition would include.
- No route or stored diagnostic gains the TMDB key, and no outbound call runs
  while holding write authority.
