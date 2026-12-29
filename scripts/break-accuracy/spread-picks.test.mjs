import { describe, expect, it } from "vitest";

import { spreadPicks } from "./spread-picks.mjs";

/** A show's files, as the picker lists them. */
function files(show, count) {
  return Array.from({ length: count }, (_, index) => ({
    show,
    path: `/tv/${show}/${index}.mkv`,
  }));
}

describe("spreadPicks", () => {
  it("takes one file from every show before a second from any", () => {
    const picks = spreadPicks([...files("Long", 40), ...files("Short", 2)], 1);

    expect(new Set(picks.slice(0, 2).map(({ show }) => show)).size).toBe(2);
    expect(new Set(picks.slice(2, 4).map(({ show }) => show)).size).toBe(2);
    expect(picks).toHaveLength(42);
  });

  it("repeats for a seed however the files were listed, and differs for another", () => {
    const listed = files("Long", 40);

    expect(spreadPicks(listed.toReversed(), 1)).toEqual(spreadPicks(listed, 1));
    expect(spreadPicks(listed, 2)).not.toEqual(spreadPicks(listed, 1));
  });
});
