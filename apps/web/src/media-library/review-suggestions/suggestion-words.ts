import { displayCount } from "../../controls/formatting/display-count.js";
import { fileName } from "../../controls/formatting/file-name.js";
import { filesWords } from "../../controls/formatting/files-words.js";
import type {
  SuggestionGroup,
  SuggestionGroupRef,
} from "../../http/contracts/clip-type-suggestions.js";

/** Says why a group was suggested, and what to check when it starts unticked. */
export function evidenceWords({
  evidence,
  folder,
  startsTicked,
}: SuggestionGroupRef): string {
  switch (evidence) {
    case "folder_name":
      return `In a folder named ${fileName(folder)}.`;
    case "extra":
      return "Extras, such as featurettes and deleted scenes.";
    case "short":
      return startsTicked
        ? "3 minutes or shorter, with no episode number and no match."
        : "3 minutes or shorter, but beside a show's episodes. Tick the ones that are not episodes.";
    case "season_zero":
      return "Specials (season 0). Some are real episodes, so tick only the ones that are not.";
    case "no_episode_number":
      return "In a show's folder, with no episode number. Tick the ones that are not episodes.";
  }
}

/** Counts a group's files, and how many of them its tick reaches on other pages. */
export function groupFilesWords({
  files,
  fileCount,
}: Pick<SuggestionGroup, "files" | "fileCount">): string {
  const elsewhere = fileCount - files.length;
  return elsewhere > 0
    ? `${filesWords(fileCount)}, ${filesWords(elsewhere)} on other pages`
    : filesWords(fileCount);
}

/** Says why ticks the owner made are gone. */
export const LIST_CHANGED_WORDS =
  "The list has changed since you ticked these files, so nothing is ticked now. Look again before you answer.";

/** Says what the buttons reach that is out of sight, and what Decline costs. */
export function declineWords(count: number, onOtherPages: number): string {
  const elsewhere =
    onOtherPages > 0 ? `, ${displayCount(onOtherPages)} on other pages` : "";
  return `${filesWords(count)} ticked${elsewhere}. Decline cannot be undone: kraziTV will not suggest a type for ${count === 1 ? "it" : "them"} again.`;
}

/**
 * Reports an answer by the server's count, which leaves out what had changed
 * by the time it arrived, and says so when that is fewer than were `sent`.
 */
export function answeredWords(
  answer: "accept" | "decline",
  count: number,
  sent: number,
): string {
  if (count === 0)
    return "Nothing changed. The list was no longer the one you saw, so look again before you answer.";
  const left =
    count < sent
      ? ` The other ${filesWords(sent - count)} had changed since the list was shown, so kraziTV left ${sent - count === 1 ? "it" : "them"} alone.`
      : "";
  const done =
    answer === "accept"
      ? `Accepted the suggested type of ${filesWords(count)}.`
      : `Declined ${filesWords(count)}. kraziTV will not suggest a type for ${count === 1 ? "it" : "them"} again.`;
  return done + left;
}
