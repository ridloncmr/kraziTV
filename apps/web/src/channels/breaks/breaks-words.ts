import type { Choice } from "../../controls/choice-field/choice-field.js";
import { CLIP_TYPE_LABELS } from "../../clip-types/clip-type-label.js";
import { displayCount } from "../../controls/formatting/display-count.js";
import { displayDuration } from "../../controls/formatting/display-duration.js";
import { filesWords } from "../../controls/formatting/files-words.js";
import { ApiError } from "../../http/api-error.js";
import type {
  AdAmount,
  BreakSettings,
  InfomercialSettings,
} from "../../http/contracts/break-settings.js";
import type {
  Bucket,
  BumperDirection,
  ChannelBucket,
  ListedBucketMember,
} from "../../http/contracts/channel-buckets.js";
import type { FoundMember } from "../../media-search/collection-or-item-search.js";

/** What the tab is for, above its buckets. */
export const BREAKS_INTRO =
  "What this channel airs around its shows. A kind with nothing in it never airs.";

/** Says under Commercials what adding the first of them starts. */
export const FINDING_BREAKS =
  "kraziTV will look for places to put these in this channel's shows. It runs in the background.";

/** Follows a failed read of the rules, when the bucket cannot be trusted to name each one it replaces. */
export const RULES_UNREAD =
  "Without this channel's rules, kraziTV can't say here which ones infomercials replace.";

/** What an empty bucket reads, which is also how it is turned off. */
export const EMPTY_BUCKET = "Nothing yet";

/**
 * Follows a change that failed. An answer that never came leaves open whether
 * it was saved, so this promises only that the list is read again.
 */
export const CHECK_THE_LIST =
  "This list is read again after a change fails. Check it before you try again.";

/** The same for adding, where the picker is in sight rather than the bucket's own list. */
export const CHECK_WHAT_WAS_ADDED =
  "Your picks are kept. Anything that was already added can't be checked above.";

/**
 * Words a refused addition. The server names a pick deleted since it was
 * listed in its own terms, and sending it again can never work, so the owner
 * reads which of the `sent` picks it is and what to do instead; any other
 * failure keeps its shared words.
 */
export function addFailure(
  error: Error | undefined,
  sent: readonly FoundMember[],
): Error | undefined {
  if (
    !(error instanceof ApiError) ||
    !["media_item_not_found", "media_collection_not_found"].includes(error.code)
  ) {
    return error;
  }
  const { mediaCollectionId, mediaItemIds } = error.details;
  const gone = sent.find(({ member }) =>
    member.kind === "collection"
      ? member.mediaCollectionId === mediaCollectionId
      : Array.isArray(mediaItemIds) &&
        mediaItemIds.includes(member.mediaItemId),
  );
  return new Error(
    gone
      ? `${gone.name} could not be added: it is no longer in your library, so nothing was saved. Remove it under Selected, then add the rest.`
      : "Something you picked is no longer in your library, so nothing was saved. Remove it under Selected, then add the rest.",
  );
}

/** Names a bucket for everything it holds, from the type words every screen shares. */
export function bucketName(bucket: Bucket): string {
  const label = CLIP_TYPE_LABELS[bucket];
  return bucket === "filler" ? label : `${label}s`;
}

/** Names a bucket inside a sentence, as in "there are no station IDs". */
export function bucketNameInText(bucket: Bucket): string {
  return lowerFirst(bucketName(bucket));
}

/** Lowers only the first letter, so "Station ID" keeps its capitals. */
function lowerFirst(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/** Says why nothing can be added while the bucket's list may be out of date. */
export function waitingForBucketWords(bucket: Bucket): string {
  return `You can add once kraziTV has read ${bucketName(bucket)} again.`;
}

/** What one or several of a bucket's clips are called inside a sentence. */
function clipNoun(bucket: Bucket, count: number): string {
  if (bucket === "commercial") return count === 1 ? "ad" : "ads";
  if (bucket === "filler") return count === 1 ? "filler clip" : "filler clips";
  return count === 1
    ? lowerFirst(CLIP_TYPE_LABELS[bucket])
    : bucketNameInText(bucket);
}

/**
 * Says how much variety a filled bucket has, and how long it runs. "About", because kraziTV cannot
 * tell when two files hold the same ad; one file leaves no such doubt.
 */
export function bucketCountWords({
  bucket,
  clipCount,
  totalDurationMs,
}: ChannelBucket): string {
  if (clipCount === 0) return "Nothing here can air right now.";
  const total = `${displayDuration(totalDurationMs)} total`;
  if (clipCount === 1) return `1 ${clipNoun(bucket, 1)}, ${total}.`;
  return `About ${displayCount(clipCount)} different ${clipNoun(bucket, clipCount)}, ${total}.`;
}

/**
 * Follows the count of Commercials with how often each ad would come round, so
 * the owner can tell whether that is variety enough. It is information, not a
 * limit, and an estimate.
 */
export function repetitionWords(
  clipCount: number,
  airingsPerDay: number,
): string {
  const times = Math.round(airingsPerDay);
  const often =
    times < 1
      ? "less than once a day"
      : times === 1
        ? "about once a day"
        : `about ${displayCount(times)} times a day`;
  return `${clipCount === 1 ? "It" : "Each"} would air ${often}.`;
}

/** Says what a member is, which its name alone may not. */
export function memberKindWords({ source }: ListedBucketMember): string {
  return source.kind === "collection" ? "Collection" : "File";
}

/**
 * Says why a member gives fewer clips than it holds, or nothing when there is
 * nothing the owner should know. Files that are too short are named even
 * beside others that air, because they never will; unplayable ones only when
 * nothing else explains why the member gives none.
 */
export function leftOutWords({
  source,
  itemCount,
  clipCount,
  tooShortCount,
}: ListedBucketMember): string | undefined {
  if (itemCount === 0) return "Nothing in it yet";
  if (tooShortCount > 0) {
    const are = tooShortCount === 1 ? "is" : "are";
    return `${filesWords(tooShortCount)} ${are} shorter than 3 seconds, too short to air`;
  }
  if (clipCount > 0) return undefined;
  if (source.kind === "media_item") {
    return "This file can't be played right now";
  }
  return itemCount === 1
    ? "Its only file can't be played right now"
    : `None of its ${filesWords(itemCount)} can be played right now`;
}

/** Says that some of what a member gives Infomercials never airs there, or nothing when all of it can. */
export function tooLongWords({
  tooLongForWindowCount = 0,
}: ListedBucketMember): string | undefined {
  if (tooLongForWindowCount === 0) return undefined;
  const are = tooLongForWindowCount === 1 ? "is" : "are";
  return `${filesWords(tooLongForWindowCount)} ${are} too long to fit between From and To`;
}

/** Refuses a window that could mean no time at all or all day. */
export const SAME_WINDOW_TIMES =
  "From and To are the same time, so this was not saved. Pick two different times.";

/** Names the choice of how the guide lists infomercials. */
export const HIDE_TITLES = "Hide titles in the guide";

/** What hiding them puts in their place. */
export const HIDE_TITLES_HINT =
  "Lists every infomercial as Paid Programming, in Program Guide and in Plex.";

/** What sorting bumpers does, and that it reaches past this channel. */
export const SORT_BUMPERS_INTRO =
  "Say which bumpers lead into a break and which lead back to the show. Your choice belongs to the file, so it applies on every channel that airs it.";

/** Shown while the list has more than one page, since turning one clears the ticks. */
export const TICKS_COVER_ONE_PAGE =
  "Ticked files are set one page at a time. Turning the page clears the ticks.";

/** What the list reads once nothing is left in it. */
export const NO_BUMPERS =
  "No bumpers here can air right now. Close this to see why.";

/** Said when a list read again no longer shows every ticked file. */
export const TICKED_FILES_LEFT =
  "Some files you ticked are no longer on this page, so they won't be changed.";

/** The ways a bumper can face, in the order they are offered. */
export const BUMPER_DIRECTIONS: readonly BumperDirection[] = [
  "out",
  "in",
  null,
];

/** Names the way a bumper faces, by when it airs. */
export function bumperDirectionWords(direction: BumperDirection): string {
  if (direction === null) return "Either";
  return direction === "out" ? "Going to a break" : "Coming back";
}

/** Leads the buttons that set every ticked file, or says how to use them. */
export function setTickedWords(count: number): string {
  return count === 0
    ? "Tick files to set them together."
    : `Set ${filesWords(count)} to:`;
}

/** Tells what setting the ticked files did, since their ticks are gone. */
export function bumpersSetWords(
  count: number,
  direction: BumperDirection,
): string {
  return `${filesWords(count)} set to ${bumperDirectionWords(direction)}.`;
}

/**
 * Words a refusal over a file deleted since the list was read, which the
 * server refuses the whole write for. Any other error keeps its own words.
 */
export function bumperSaveError(error: Error | undefined): Error | undefined {
  return error instanceof ApiError && error.code === "media_item_not_found"
    ? new Error(
        "Some of these files are no longer in your library, so nothing was saved.",
      )
    : error;
}

/** Names the settings below the buckets, or what stands in their place. */
export const BREAK_SETTINGS = "Break settings";

/** Stands where the settings would, for a channel whose clips cannot fill the time to a half hour. */
export const WILL_NOT_LINE_UP =
  "Shows on this channel won't line up with the clock. Promos, bumpers, and station IDs are too short to fill the time to the next half hour. Add commercials or filler to line them up.";

/** Follows a setting whose save failed, which may still have been saved if no answer came. */
export const CHECK_THE_SETTINGS =
  "These settings are read again after a change fails. Check them before you try again.";

/** What lining up does to the breaks, and what choosing Never means. */
export const CLOCK_HINT =
  "kraziTV makes breaks longer or shorter so shows start on the hour or half hour as often as it can. Never lets each show start whenever the last one ends.";

/** What **Ads in shows** reads while the clock decides it. */
export const SET_BY_THE_CLOCK = "Set by the clock";

/** How to get the choice of **Ads in shows** back. */
export const SET_BY_THE_CLOCK_HINT =
  "To choose this yourself, set Line up with the clock to Never.";

/** Why a movie kept whole may air less than **Ads in movies** says. */
export const BEFORE_AND_AFTER_HINT =
  "The breaks before and after a movie are kept short, so it may get fewer ads than Ads in movies says.";

/** Why a break can still run past the longest one chosen. */
export const LONGEST_BREAK_HINT =
  "kraziTV adds breaks rather than going past this. When a show has too few places for them, a break can still run longer.";

const AD_AMOUNTS: readonly Choice<AdAmount>[] = [
  { value: "light", label: "Light" },
  { value: "normal", label: "Normal" },
  { value: "heavy", label: "Heavy" },
];

/** Every choice of each break setting, default first except the minutes, which run in order. */
export const BREAK_SETTING_CHOICES: {
  [
    Setting in Exclude<keyof BreakSettings, keyof InfomercialSettings>
  ]: readonly Choice<BreakSettings[Setting]>[];
} = {
  clockAlignment: [
    { value: "every_couple_of_hours", label: "Every couple of hours" },
    { value: "every_show", label: "Every show" },
    { value: "never", label: "Never" },
  ],
  commercialsAir: [
    { value: "during_and_between_shows", label: "During and between shows" },
    { value: "between_shows_only", label: "Between shows only" },
  ],
  adsInShows: AD_AMOUNTS,
  adsInMovies: AD_AMOUNTS,
  movieBreaks: [
    { value: "throughout", label: "Throughout" },
    { value: "before_and_after_only", label: "Before and after only" },
  ],
  longestBreakMinutes: Array.from({ length: 10 }, (_, index) => ({
    value: index + 1,
    label: spelledOutMinutes(index + 1),
  })),
};

/** The programs whose ads show what the amounts mean. */
const EXAMPLE_PROGRAMS = {
  episode: { minutes: 22, name: "a 22-minute episode" },
  movie: { minutes: 85, name: "an 85-minute movie" },
};

/**
 * Says what every amount comes to in a typical program, from the rates the server
 * sends, so the owner can compare them before choosing.
 */
export function adAmountWords(
  adsPerHourMs: Readonly<Record<AdAmount, number>>,
  example: keyof typeof EXAMPLE_PROGRAMS,
): string {
  const { minutes, name } = EXAMPLE_PROGRAMS[example];
  const [first, ...rest] = AD_AMOUNTS.map(
    ({ value, label }) =>
      `${label}: about ${spelledOutMinutes(roundMinutes((adsPerHourMs[value] / 3_600_000) * minutes))}`,
  );
  return `${first} in ${name}. ${rest.join(". ")}.`;
}

/** Rounds to a whole minute, or to a half below two, where a whole one would be far off. */
function roundMinutes(minutes: number): number {
  return minutes < 2 ? Math.round(minutes * 2) / 2 : Math.round(minutes);
}

/** Names a length in minutes, in full, where a lineup size abbreviates it. */
function spelledOutMinutes(minutes: number): string {
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}
