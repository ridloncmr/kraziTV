import { CLIP_TYPE_LABELS } from "../clip-types/clip-type-label.js";
import { displayClockTime } from "../controls/formatting/display-time.js";
import type { ChannelState } from "../http/contracts/channels.js";

/**
 * Says what is on the air now. A clip is never named: its program is, with
 * when it comes back, or that the program is over in the break after it.
 */
export function onAirLabel(state: ChannelState): string {
  const { program, currentItem } = state;
  if (program === null)
    return currentItem ? airingLabel(currentItem) : offAirWords(state.reason);
  if (currentItem.type === "program") return program.title;
  return program.returnsAt === null
    ? `In a break after ${program.title}`
    : `${program.title} — In a break, back at ${displayClockTime(program.returnsAt)}`;
}

/**
 * Names the clip airing by its kind and file, for Live Monitor alone, or null
 * when none airs. A clip with no file is named by its kind.
 */
export function clipWords(item: ChannelState["currentItem"]): string | null {
  if (item?.type !== "clip") return null;
  const kind = CLIP_TYPE_LABELS[item.clipKind];
  return item.mediaItemId === null ? kind : `${kind}: ${item.title}`;
}

/**
 * Names one item: a program by its title, planned off-air time as Off air with
 * the resume time the server worded in the programming timezone.
 */
export function airingLabel(
  item: NonNullable<ChannelState["nextProgram"]>,
): string {
  return item.type === "off_air"
    ? `Off air — programming resumes at ${item.resumeTime}`
    : item.title;
}

/**
 * Says in the owner's words why nothing is on air, from the server's reason
 * code; a code this browser does not know yet gets a plain fallback. A gap
 * has several causes, such as shows whose media is missing or too short to
 * air or only rule-only shows with no rule active, so its advice names every
 * place to look.
 */
export function offAirWords(reason: ChannelState["reason"]): string {
  switch (reason) {
    case "schedule_gap":
      return "Nothing is scheduled right now. Check that the channel's shows have media that can air (not missing, too short, or for breaks only), and its Lineup and Rules tabs.";
    case "media_unavailable":
      return "The program scheduled now can't be played. Its file may be missing; check the Media Library.";
    default:
      return "Nothing is on air right now.";
  }
}
