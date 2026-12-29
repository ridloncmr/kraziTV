import type {
  SuggestionAnswer,
  SuggestionGroup,
  SuggestionSelection,
} from "../http/contracts/clip-type-suggestions.js";
import type { BrowserApi } from "./browser-api.js";

const ROUTE = "/media-items/clip-type-suggestions";

/** A group of `fileCount` short files, named by its folder; tests override what they assert. */
export function suggestionGroup(
  folder: string,
  fileCount: number,
  overrides: Partial<SuggestionGroup> = {},
): SuggestionGroup {
  return {
    mediaRootId: "root",
    evidence: "folder_name",
    folder,
    startsTicked: true,
    clipType: "commercial",
    fileCount,
    files: Array.from({ length: fileCount }, (_, index) => ({
      mediaItemId: `${folder}/${index + 1}`,
      title: `${folder.split("/").at(-1)} ${index + 1}`,
      path: `${folder}/${index + 1}.mkv`,
      durationMs: 30_000,
    })),
    ...overrides,
  };
}

/**
 * Serves suggestions as the server does: pages count files across groups, the
 * count equals the list's total, and an answer settles the selected files that
 * are still suggested and says how many those were. A group not named file by
 * file is passed over when the list is no longer the one that was answered.
 */
export function serveSuggestions(api: BrowserApi, groups: SuggestionGroup[]) {
  let waiting = groups;
  const total = () =>
    waiting.reduce((sum, group) => sum + group.files.length, 0);
  const fingerprint = () =>
    JSON.stringify(
      waiting.map((group) => [
        group.folder,
        group.files.map((file) => file.mediaItemId),
      ]),
    );
  api.handle(ROUTE, ({ query }) => {
    const limit = Number(query.get("limit"));
    const offset = Number(query.get("offset"));
    let before = 0;
    const page = waiting.flatMap((group) => {
      const files = group.files.slice(
        Math.max(0, offset - before),
        Math.max(0, offset + limit - before),
      );
      before += group.files.length;
      return files.length === 0
        ? []
        : [{ ...group, files, fileCount: group.files.length }];
    });
    return api.response({
      groups: page,
      total: total(),
      fingerprint: fingerprint(),
    });
  });
  api.handle(`${ROUTE}/count`, () => api.response({ total: total() }));
  for (const [answer, counted] of [
    ["accept", "acceptedItemCount"],
    ["decline", "declinedItemCount"],
  ] as const) {
    api.handle(
      `${ROUTE}/${answer}`,
      ({ body }) => {
        const answered = body as SuggestionAnswer;
        const isUnchanged = answered.fingerprint === fingerprint();
        const selections = answered.selections.filter(
          (selection) => isUnchanged || selection.mediaItemIds,
        );
        const before = total();
        waiting = waiting
          .map((group) => ({
            ...group,
            files: group.files.filter(
              (file) =>
                !selections.some((selection) =>
                  reaches(selection, group, file.mediaItemId),
                ),
            ),
          }))
          .filter((group) => group.files.length > 0);
        return api.response({ [counted]: before - total() });
      },
      "POST",
    );
  }
}

// Whether an answer names a file of a group, by the server's rule.
function reaches(
  selection: SuggestionSelection,
  group: SuggestionGroup,
  id: string,
): boolean {
  return (
    selection.mediaRootId === group.mediaRootId &&
    selection.evidence === group.evidence &&
    selection.folder === group.folder &&
    selection.startsTicked === group.startsTicked &&
    (selection.mediaItemIds?.includes(id) ?? true) &&
    !selection.exceptMediaItemIds?.includes(id)
  );
}
