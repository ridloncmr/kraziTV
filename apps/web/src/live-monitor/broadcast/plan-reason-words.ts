import type {
  BroadcastState,
  PlanReason,
} from "../../http/contracts/broadcast.js";
import { isFoundChipTooSlow } from "../../video-encoder/found-chip-too-slow.js";

type Rule = PlanReason["rule"];
type EncoderReason = Extract<PlanReason, { rule: "encoder" }>;

/** What a sentence may need beyond its reason, so none contradicts another. */
type Planned = Pick<BroadcastState, "plan" | "encoder">;

/** Said whenever the processor took over from a chip that kept failing. */
export const CHIP_STOPPED =
  "The graphics chip stopped encoding after repeated errors, so the processor is doing it. Test it again in Account Settings.";

/** One sentence for every rule kraziMorph can give; a rule missing here fails the typecheck. */
const REASON_WORDS: {
  [Name in Rule]: (
    reason: Extract<PlanReason, { rule: Name }>,
    planned: Planned,
  ) => string | undefined;
} = {
  hint: ({ hint }) => HINT_WORDS[hint],
  native_canvas: ({ from, to }, { plan }) => {
    // A later rule changes the size, so the file cannot be said to keep it.
    if (hasRule(plan, "ceiling") || hasRule(plan, "pillarbox"))
      return `Picture size is Match each show, so kraziTV starts from the picture's own size, ${to}.`;
    return from === to
      ? "Picture size is Match each show, so the file keeps its size."
      : `Picture size is Match each show, so the picture airs at its own size, ${to}.`;
  },
  native_frame_rate: () =>
    "The frame rate follows the file's, so no frame is repeated.",
  default_frame_rate: ({ because }) => DEFAULT_FRAME_RATE_WORDS[because],
  ceiling: ({ ceiling }, { plan }) => {
    // The saved size was lowered first, so the picture may well fit that one.
    const limit = hasRule(plan, "ceiling_unavailable")
      ? `${ceiling}p`
      : "the channel's Picture size";
    return `The picture is larger than ${limit}, so it is scaled down to fit.`;
  },
  ceiling_unavailable: () =>
    "The channel's saved Picture size is not available now, so it airs at 1080p at most.",
  fixed_canvas: (_reason, { plan }) =>
    plan.reasons.some(
      (reason) => reason.rule === "hint" && reason.hint === "play_safe",
    )
      ? "Play it safe fits the picture to the channel's full size."
      : "Picture size is Always, so every show is fitted to one size.",
  pillarbox: () =>
    "4:3 shows is Fit a widescreen picture, so bars are drawn in at the sides.",
  unknown_facts: () =>
    "The file's details are unknown, so it gets the channel's fixed size. Rescan to read them.",
  no_video: () =>
    "There is no picture to match, so it gets the channel's full size.",
  previous_item: () =>
    "The off-air card keeps the size and frame rate of what aired before it.",
  // Not its size: an encoder that changed since the show started can air the
  // break at another one when Picture size is above 1080p.
  show_canvas: () =>
    "A break follows the shape and frame rate of the show it belongs to.",
  deinterlace: ({ because }) => DEINTERLACE_WORDS[because],
  station_bug: () =>
    "The logo in the corner comes from the channel's Branding tab.",
  encoder: ({ because }, { encoder }) => ENCODER_WORDS[because]?.(encoder),
  quality: () => "Picture quality comes from the channel's Broadcast tab.",
  effort: () => "Effort comes from the channel's Broadcast tab.",
  startup: () => "kraziTV starts a channel on Low so it comes on quickly.",
  clip_volume: ({ follows, gainDb }) => {
    const change =
      gainDb === 0
        ? "keeps its own volume"
        : gainDb < 0
          ? `airs ${-gainDb} dB quieter`
          : // Its loudest moments may be raised less, or not at all.
            `airs up to ${gainDb} dB louder`;
    return follows === "show"
      ? `A break follows the volume of the show around it, so this ${change}.`
      : `There is no show's volume to follow here, so this follows a typical one and ${change}.`;
  },
  unmeasured_clip_volume: ({ gainDb }) =>
    gainDb === 0
      ? "kraziTV hasn't measured how loud this is, so it keeps its own volume."
      : `kraziTV hasn't measured how loud this is, and the show around it is quiet, so it airs ${Math.abs(gainDb)} dB quieter.`,
  sound: ({ layout }) =>
    `Sound goes out in ${layout}, the same for every program on the channel.`,
};

const HINT_WORDS = {
  play_safe: "You marked this file Play it safe.",
  shape: "You marked this file as having black bars, so they are cropped off.",
  progressive: "You marked this file progressive.",
} as const;

const DEFAULT_FRAME_RATE_WORDS = {
  fixed: "A picture fitted to one size airs at 30 fps.",
  unknown: "There is no known frame rate to match, so it airs at 30 fps.",
  too_low:
    "The file's frame rate is too low to broadcast, so it airs at 30 fps.",
} as const;

const DEINTERLACE_WORDS = {
  header: "The file says it is interlaced, so kraziTV fixes the combing.",
  detected:
    "The scan saw interlacing in the picture, so kraziTV fixes the combing.",
  hint: "You marked this file interlaced.",
  always: "Interlacing is Always fix, so kraziTV fixes every file.",
} as const;

/** Why the item got its encoder; a value missing here fails the typecheck. */
const ENCODER_WORDS: Record<
  EncoderReason["because"],
  (encoder: Planned["encoder"]) => string
> = {
  hardware: () => "kraziTV found a graphics chip that can encode, so it does.",
  software_only: () =>
    "Video encoder is Software only, so the processor does it.",
  none_found: noneFoundWords,
  retry: ({ disabledAfterFailure }) =>
    disabledAfterFailure
      ? CHIP_STOPPED
      : "The graphics chip could not start this program, so the processor does it instead.",
  disabled_after_failure: () => CHIP_STOPPED,
};

/**
 * Says why no chip was there to use. The item keeps the encoder it was planned
 * with, but the check's result is read now, so an item planned before a chip
 * was found says so rather than that there is none.
 */
function noneFoundWords({
  candidates,
  disabledAfterFailure,
}: Planned["encoder"]): string {
  if (disabledAfterFailure) return CHIP_STOPPED;
  if (isFoundChipTooSlow(candidates))
    return "The graphics chip found is too slow, so the processor does it.";
  if (
    candidates.every(({ status }) => status === "failed") &&
    candidates.length > 0
  )
    return "No graphics chip found that can encode, so the processor does.";
  return "No graphics chip had been found when this started, so the processor does it.";
}

/** Whether a rule shaped the plan. */
function hasRule(plan: Planned["plan"], rule: Rule): boolean {
  return plan.reasons.some((reason) => reason.rule === rule);
}

/**
 * Words every reason of a plan, in the order kraziMorph applied them. A rule,
 * or a rule's value, this browser does not know yet, after an upgrade behind
 * an open page, is left out.
 */
export function planReasonWords(planned: Planned): string[] {
  return planned.plan.reasons.flatMap((reason) => {
    // Each entry takes its own rule's reason, which the lookup cannot express.
    const words = REASON_WORDS[reason.rule] as
      | ((reason: PlanReason, planned: Planned) => string | undefined)
      | undefined;
    return words?.(reason, planned) ?? [];
  });
}
