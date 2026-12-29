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

/**
 * Reports an answer by the server's count, which leaves out files whose
 * suggestion had gone by the time it arrived.
 */
export function answeredWords(
  answer: "accept" | "decline",
  count: number,
): string {
  if (count === 0)
    return "Nothing changed. Those files were no longer suggested.";
  return answer === "accept"
    ? `Accepted the suggested type of ${filesWords(count)}.`
    : `Declined ${filesWords(count)}. kraziTV will not suggest a type for ${count === 1 ? "it" : "them"} again.`;
}
