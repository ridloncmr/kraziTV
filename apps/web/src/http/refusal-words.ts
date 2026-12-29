import { offAirWords } from "../channel-observation/airing-words.js";
import { specialWords } from "../channels/specials/special-words.js";
import { stretchProblemWords } from "../channels/stretch/stretch-words.js";
import { displayTime } from "../controls/formatting/display-time.js";
import { tmdbFailureWords } from "../media-library/content-metadata/match-state-label.js";
import { ApiError } from "./api-error.js";

/**
 * One field a refusal names: its dotted path in the body, its Zod issue
 * code, and what the server sends beside the code to word it by: the
 * length limit a too-long or too-short value broke, and the kind of a
 * problem a custom check found.
 */
type RefusedField = {
  path: string;
  code: string;
  maximum?: number;
  minimum?: number;
  problemKind?: string;
};

/** A field's sentence, or how to word it from the limit the field carries. */
type FieldSentence = string | ((field: RefusedField) => string);

/**
 * Words a length limit from the number the server sent, never a copy of
 * it, so a changed cap can never make the sentence wrong; without one the
 * sentence still says what to change.
 */
function limitSentence(
  limit: "maximum" | "minimum",
  withLimit: (limit: number) => string,
  withoutLimit: string,
): FieldSentence {
  return (field) => {
    const value = field[limit];
    return value === undefined ? withoutLimit : withLimit(value);
  };
}

// Every name the server caps, a channel's, a collection's, a show's, a
// rule's, and the account's, says it the same way, with its own limit.
const NAME_WORDS = {
  too_small: "Type a name.",
  too_big: limitSentence(
    "maximum",
    (maximum) => `Use a shorter name: at most ${maximum} characters.`,
    "Use a shorter name.",
  ),
};

// The owner's sentence for each field the server can refuse, by the Zod
// issue code that refused it, saying what a good value looks like
// (release-polish spec 0002). Keying by code keeps every sentence true: a
// login refuses only a password's length cap, never its setup minimum. A
// field or code not listed falls back to the server's message, so nothing
// is silently lost.
const FIELD_WORDS: Record<string, Partial<Record<string, FieldSentence>>> = {
  number: {
    custom:
      "A channel number is a whole number such as 12, or one with a subchannel such as 12.1.",
  },
  name: NAME_WORDS,
  displayName: NAME_WORDS,
  password: {
    too_small: limitSentence(
      "minimum",
      (minimum) => `Use a password of at least ${minimum} characters.`,
      "Use a longer password.",
    ),
    too_big: limitSentence(
      "maximum",
      (maximum) => `Use a password of at most ${maximum} characters.`,
      "Use a shorter password.",
    ),
  },
  newPassword: {
    too_small: limitSentence(
      "minimum",
      (minimum) => `Use a new password of at least ${minimum} characters.`,
      "Use a longer new password.",
    ),
    too_big: limitSentence(
      "maximum",
      (maximum) => `Use a new password of at most ${maximum} characters.`,
      "Use a shorter new password.",
    ),
  },
  path: {
    custom:
      "Type the full path of a folder on the server, starting from its root.",
  },
  startsAt: {
    invalid_union: "Type a start date and time.",
    invalid_format: "Type a start date and time.",
  },
  // Both end checks are custom: an end before the start, and a collection
  // special with no end. One sentence is true of both.
  endsAt: {
    custom: "Pick an end after the start.",
    invalid_format: "Type an end date and time.",
  },
  // A rule's calendar conditions, each on the rule's When tab. A range
  // ending before it starts and a day that does not exist share one
  // sentence per field, true of both.
  endDate: {
    custom: "On the When tab, pick a Through date on or after the From date.",
  },
  startMonthDay: {
    custom: "On the When tab, type a From day that exists, as MM-DD.",
  },
  endMonthDay: {
    custom: "On the When tab, type a Through day that exists, as MM-DD.",
  },
  endMinute: {
    custom:
      "On the When tab, pick hours that end at a different time than they start.",
  },
};

/**
 * The fields an `invalid_request` refusal names in `details.fields`, in the
 * server's order, with the limit or problem kind each carries. The one
 * parser of that shape, so every caller reads it the same way; an entry
 * without a path and code is skipped, a value of the wrong type is left
 * out, and anything else has none.
 */
export function refusedFields(error: Error | undefined): RefusedField[] {
  if (!(error instanceof ApiError)) return [];
  const fields: unknown[] = Array.isArray(error.details.fields)
    ? error.details.fields
    : [];
  return fields.flatMap((field) => {
    if (typeof field !== "object" || field === null) return [];
    const { path, code, maximum, minimum, problemKind } = field as Record<
      string,
      unknown
    >;
    if (typeof path !== "string" || typeof code !== "string") return [];
    return [
      {
        path,
        code,
        ...(typeof maximum === "number" && { maximum }),
        ...(typeof minimum === "number" && { minimum }),
        ...(typeof problemKind === "string" && { problemKind }),
      },
    ];
  });
}

/**
 * The owner's sentence for one refused field, by the field's own name:
 * `assignments[1].name` is `name`, since the sentence for a field is the
 * same wherever the field sits.
 */
function fieldSentence(field: RefusedField): string | undefined {
  const name = field.path
    .replace(/\[\d+\]/g, "")
    .split(".")
    .at(-1);
  const sentence =
    name === undefined ? undefined : FIELD_WORDS[name]?.[field.code];
  return typeof sentence === "function" ? sentence(field) : sentence;
}

/**
 * Whether a code belongs to specials alone. A code several routes share,
 * such as `media_item_not_found`, is worded only where the special preview
 * knows the context.
 */
function isSpecialCode(code: string): boolean {
  return code.startsWith("reservation_") || code === "airing_off_air_conflict";
}

/**
 * The owner's sentence for a refusal its code alone explains: what to
 * change, in the words the screens use (show, lineup, special, Plays at a
 * time), naming a rule by its name and never an ID. A code not listed gets
 * nothing (release-polish spec 0004).
 */
function codeWords(
  code: string,
  details: Record<string, unknown>,
): string | undefined {
  switch (code) {
    case "media_collection_in_use":
      return "This collection is in a channel's lineup or a special. Remove it there first.";
    case "series_not_found":
      return "No file is matched to this series any more. Close this and open it again.";
    case "programming_member_assigned":
      return "Another show on this channel already plays that.";
    case "bucket_out_of_date":
      return "This list was changed somewhere else, so nothing was saved.";
    case "internal_error":
      return "kraziTV hit a problem it could not recover from. Try again; if it keeps happening, check the kraziTV log.";
    case "schedule_busy":
      return "kraziTV is busy saving another change. Try again in a moment.";
    case "programming_assignment_not_found":
      return "That show is no longer in the lineup. Refresh and pick again.";
    case "media_root_removal_pending":
      return `This folder was deleted while a channel was still airing from it. Add it again ${typeof details.airingUntil === "string" ? `after ${displayTime(details.airingUntil)}` : "once that program ends"}.`;
    case "programming_rule_stretch_invalid":
      return stretchProblemWords(details.problemKind);
    case "programming_rule_stretch_conflict": {
      const rule =
        typeof details.ruleName === "string"
          ? `Rule "${details.ruleName}"`
          : "A rule on this channel";
      const fix = stretchProblemWords(details.problemKind);
      return `${rule} follows this show's settings, and this change would break them. Change the rule first: ${fix.charAt(0).toLowerCase()}${fix.slice(1)}`;
    }
    // True for the few seconds a channel runs on after its last viewer too.
    case "channels_airing":
      return "A channel is still running. Stop watching every channel, wait a few seconds, then test the encoder again.";
    // A match decision TMDB refused for the key is the owner's to fix, said
    // as Media details says a stored failure of that kind.
    case "tmdb_key_rejected":
      return tmdbFailureWords("key_rejected");
    // A channel with no shows is sent to the Lineup tab. Shows that cannot
    // air, or a reason added later, get the off-air words, which already
    // name every place to look; the server's sentence never shows.
    case "channel_unschedulable":
      return details.reason === "no_programming_assignment"
        ? "This channel has no shows yet. Add shows on the Lineup tab."
        : offAirWords("schedule_gap");
    default:
      return undefined;
  }
}

/**
 * Words a refusal for the owner: what to change for each refused field the
 * web app knows, a special refusal's sentence, or the sentence for a code
 * that explains itself. Returns nothing for a code or field it does not
 * know, and for an error that is not a refusal, so the caller shows the
 * server's message instead (release-polish spec 0002, decision 1).
 */
export function refusalWords(error: Error | undefined): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (isSpecialCode(error.code)) {
    return specialWords(error.code, error.details);
  }
  const words = codeWords(error.code, error.details);
  if (words !== undefined) return words;
  if (error.code !== "invalid_request") return undefined;
  const sentences = new Set(
    refusedFields(error).flatMap((field) => fieldSentence(field) ?? []),
  );
  return sentences.size === 0 ? undefined : [...sentences].join(" ");
}
