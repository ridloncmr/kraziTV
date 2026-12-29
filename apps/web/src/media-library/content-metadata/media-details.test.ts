// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ALIEN,
  CHANGED,
  FIREFLY,
  OUTAGE,
  SOURCE_FACTS,
  THING,
  itemWith,
} from "../../testing/admin-fixtures.js";
import {
  openCorrection,
  openMediaDetails as openDetails,
  showMediaLibrary as showCatalog,
  typeCorrection as type,
} from "../../testing/media-library-actions.js";
import { breakPoint, itemBreaks } from "../../testing/break-scan-fixtures.js";
import { FakeIntersectionObserver } from "../../testing/fake-intersection-observer.js";
import { scanStatus } from "../../testing/scan-fixtures.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NOTICE =
  "This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.";

/** The listed row showing `title`. */
function rowOf(title: string) {
  return screen.getByText(title).closest("tr")!;
}

it("labels each item's match state, naming a failed lookup apart from unmatched", async () => {
  await showCatalog([
    ALIEN,
    OUTAGE,
    itemWith("The Thing", { matchState: "ambiguous" }),
    itemWith("Nothing", { matchState: "unmatched" }),
    itemWith("Making of", { matchState: "extra" }),
    itemWith("Wrong", { matchState: "rejected" }),
    itemWith("New", { matchState: "not_looked_up" }),
  ]);

  const labels = {
    "Alien (1979)": "Matched",
    Outage: "Lookup failed",
    "The Thing": "Needs your choice",
    Nothing: "Unmatched",
    "Making of": "Extra",
    Wrong: "Rejected",
    New: "Not looked up",
  };
  for (const [title, label] of Object.entries(labels)) {
    expect(within(rowOf(title)).getByText(label)).toBeTruthy();
  }
});

it("names the type of anything but a show in place of a match state", async () => {
  const failed = { ...OUTAGE, clipType: "promo" as const };
  await showCatalog([
    { ...itemWith("Slinky", {}), clipType: "commercial" },
    { ...ALIEN, clipType: "filler" },
    { ...itemWith("Knives", {}), clipType: "infomercial" },
    failed,
    FIREFLY,
  ]);

  const match = (title: string) =>
    rowOf(title).querySelector(".match-cell span")?.textContent;
  expect(match("Slinky")).toBe("Commercial");
  expect(match(ALIEN.title)).toBe("Filler");
  expect(match("Knives")).toBe("Infomercial");
  expect(match(failed.title)).toBe("Promo");
  expect(match(FIREFLY.title)).toBe("Matched");
});

it("shows a matched movie typed as filler as Filler, keeping the facts it was matched to", async () => {
  await showCatalog([{ ...ALIEN, clipType: "filler" }]);

  const dialog = within(openDetails(ALIEN.title));

  expect(dialog.getByText("Type").nextElementSibling?.textContent).toBe(
    "Filler",
  );
  expect(dialog.queryByText("Match")).toBeNull();
  expect(dialog.queryByText("Matched")).toBeNull();
  expect(dialog.getByText("Alien Collection")).toBeTruthy();
});

it("shows no type for a show", async () => {
  await showCatalog([ALIEN]);

  const dialog = within(openDetails(ALIEN.title));

  expect(dialog.getByText("Match")).toBeTruthy();
  expect(dialog.queryByText("Type")).toBeNull();
});

it("offers a clip or infomercial no match choice or lookup of its own, but keeps its folder's", async () => {
  await showCatalog([
    { ...THING, clipType: "commercial" },
    { ...OUTAGE, clipType: "infomercial" },
  ]);

  for (const title of [THING.title, OUTAGE.title]) {
    const dialog = within(openDetails(title));
    expect(dialog.queryByRole("button", { name: "Choose match…" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "Retry lookup" })).toBeNull();
    expect(
      dialog.getByRole("button", { name: "Retry folder lookups" }),
    ).toBeTruthy();
    // A failed lookup's sentence promises a retry that never comes.
    expect(dialog.queryByText(/kraziTV will try again/)).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  }
});

it("lets a clip's match be kept or rejected, but offers neither when it only had candidates", async () => {
  await showCatalog([
    {
      ...ALIEN,
      clipType: "commercial",
      metadata: { ...ALIEN.metadata, fileChanged: true },
    },
    { ...THING, clipType: "commercial" },
    { ...THING, id: "show", title: "The Thing, a show" },
  ]);
  const offered = (title: string) => {
    const dialog = within(openDetails(title));
    const names = ["Keep match", "Reject match"].filter((name) =>
      dialog.queryByRole("button", { name }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    return names;
  };

  expect(offered(ALIEN.title)).toEqual(["Keep match", "Reject match"]);
  expect(offered(THING.title)).toEqual([]);
  expect(offered("The Thing, a show")).toEqual(["Reject match"]);
});

it("shows a matched movie's facts, its TMDB poster, and TMDB's notice", async () => {
  await showCatalog([ALIEN]);

  const dialog = within(openDetails("Alien (1979)"));

  for (const fact of [
    "Alien",
    "1979-05-25",
    "Horror, Science Fiction",
    "Alien Collection",
    "In space…",
  ]) {
    expect(dialog.getByText(fact)).toBeTruthy();
  }
  expect(
    dialog.getByRole("img", { name: "Poster for Alien" }).getAttribute("src"),
  ).toBe("https://image.tmdb.org/t/p/w342/alien.jpg");
  expect(dialog.getByRole("img", { name: "TMDB" })).toBeTruthy();
  expect(dialog.getByText(NOTICE)).toBeTruthy();
});

it("describes the file itself in a File section", async () => {
  await showCatalog([
    { ...ALIEN, durationMs: 2_537_000, sourceFacts: SOURCE_FACTS },
  ]);

  const dialog = within(openDetails("Alien (1979)"));

  const section = dialog.getByRole("heading", { name: "File" });
  expect(
    Array.from(
      section.nextElementSibling!.children,
      (cell) => cell.textContent,
    ),
  ).toEqual([
    "Video",
    "1920x1080, 23.98 fps, H.264 (8-bit), progressive",
    "Audio",
    "AAC, stereo, 48 kHz",
    "Length",
    "42:17",
  ]);
  expect(dialog.queryByText("Rescan to read file details")).toBeNull();
});

it("leaves out the picture of an audio-only file", async () => {
  await showCatalog([
    {
      ...ALIEN,
      hasVideo: false,
      sourceFacts: { ...SOURCE_FACTS, video: null },
    },
  ]);

  const dialog = within(openDetails("Alien (1979)"));

  expect(dialog.queryByText("Video")).toBeNull();
  expect(dialog.getByText("AAC, stereo, 48 kHz")).toBeTruthy();
});

it.each([
  ["Video", { hasVideo: true, hasAudio: false }],
  ["Audio", { hasVideo: false, hasAudio: true }],
])(
  "says on the %s line alone that a track the file has could not be read",
  async (label, tracks) => {
    await showCatalog([
      { ...ALIEN, ...tracks, sourceFacts: { video: null, audio: null } },
    ]);

    const dialog = within(openDetails("Alien (1979)"));

    const line = dialog.getByText("Could not be read");
    expect(line.previousElementSibling?.textContent).toBe(label);
  },
);

it("asks for a rescan in place of the File section until a scan has read the file", async () => {
  await showCatalog([ALIEN]);

  const dialog = within(openDetails("Alien (1979)"));

  expect(dialog.getByText("Rescan to read file details")).toBeTruthy();
  expect(dialog.queryByRole("heading", { name: "File" })).toBeNull();
  expect(dialog.queryByText("Length")).toBeNull();
});

it("names both episodes of a multi-episode file and its series poster", async () => {
  await showCatalog([FIREFLY]);

  const dialog = within(openDetails(FIREFLY.title));

  expect(dialog.getByText("Season 1, episodes 5–6")).toBeTruthy();
  expect(dialog.getByText("Safe / Our Mrs. Reynolds")).toBeTruthy();
  expect(
    dialog.getByRole("img", { name: "Poster for Firefly" }).getAttribute("src"),
  ).toBe("https://image.tmdb.org/t/p/w342/firefly.jpg");
});

it("says when TMDB does not list a matched episode, whose numbers are the file's", async () => {
  const unlisted = {
    ...FIREFLY,
    id: "unlisted",
    title: "Firefly – S01E15",
    metadata: {
      ...FIREFLY.metadata,
      title: null,
      episodeNumber: 15,
      lastEpisodeNumber: 15,
      episodeUnlisted: true,
    },
  };
  await showCatalog([unlisted]);

  const dialog = within(openDetails(unlisted.title));

  expect(dialog.getByText("Matched; episode not listed on TMDB")).toBeTruthy();
  expect(dialog.getByText("Season 1, episode 15")).toBeTruthy();
});

it("words a failed lookup as one sentence, keeping TMDB's text as a tooltip and showing no TMDB notice", async () => {
  await showCatalog([OUTAGE]);

  const dialog = within(openDetails("Outage"));

  const why = dialog.getByText(
    "TMDB could not be reached; kraziTV will try again.",
  );
  expect(why.getAttribute("title")).toBe("TMDB answered HTTP 503");
  expect(dialog.queryByText("TMDB answered HTTP 503")).toBeNull();
  expect(dialog.queryByText(NOTICE)).toBeNull();
  expect(dialog.queryByRole("img")).toBeNull();
});

it("tells the owner to check the key by the failure's kind, whatever its stored text says", async () => {
  const rejected = {
    ...OUTAGE,
    metadata: {
      ...OUTAGE.metadata,
      lookupError: "TMDB answered HTTP 401",
      lookupErrorKind: "key_rejected" as const,
    },
  };
  await showCatalog([rejected]);

  const dialog = within(openDetails("Outage"));

  expect(
    dialog.getByText(/Check it in Account Settings\.$/).getAttribute("title"),
  ).toBe("TMDB answered HTTP 401");
  expect(dialog.queryByText(/could not be reached/)).toBeNull();
});

it.each(["unreachable", "http", "unreadable", null] as const)(
  "words a lookup failure of kind %s as kraziTV's to retry",
  async (lookupErrorKind) => {
    await showCatalog([
      { ...OUTAGE, metadata: { ...OUTAGE.metadata, lookupErrorKind } },
    ]);

    const dialog = within(openDetails("Outage"));

    expect(
      dialog.getByText("TMDB could not be reached; kraziTV will try again."),
    ).toBeTruthy();
    expect(dialog.queryByText(/Account Settings/)).toBeNull();
  },
);

it("says when a matched item's TMDB data expired, and words a failed refresh as one sentence", async () => {
  const expired = {
    ...ALIEN,
    metadata: {
      ...ALIEN.metadata,
      title: null,
      refreshError: "TMDB answered HTTP 404",
      tmdbDataExpired: true,
    },
  };
  await showCatalog([expired]);

  const dialog = within(openDetails("Alien (1979)"));

  expect(dialog.getByText("Matched")).toBeTruthy();
  expect(
    dialog
      .getByText("TMDB could not be reached; kraziTV will try again.")
      .getAttribute("title"),
  ).toBe("TMDB answered HTTP 404");
  expect(dialog.queryByText("TMDB answered HTTP 404")).toBeNull();
  expect(
    dialog.getByText(
      "TMDB data expired. It will refresh when TMDB is reachable.",
    ),
  ).toBeTruthy();
  expect(dialog.queryByText(/TMDB data refreshed/)).toBeNull();
});

it("tells the owner to check the key when a refresh failed on a rejected key", async () => {
  const rejected = {
    ...ALIEN,
    metadata: {
      ...ALIEN.metadata,
      refreshError: "TMDB rejected the key",
      refreshErrorKind: "key_rejected" as const,
    },
  };
  await showCatalog([rejected]);

  const dialog = within(openDetails("Alien (1979)"));

  expect(dialog.getByText("Matched")).toBeTruthy();
  expect(
    dialog
      .getByText("TMDB rejected the key. Check it in Account Settings.")
      .getAttribute("title"),
  ).toBe("TMDB rejected the key");
  expect(dialog.queryByText(/could not be reached/)).toBeNull();
});

it("says expired data refreshes once TMDB accepts the key when its refresh failed on a rejected key", async () => {
  const rejected = {
    ...ALIEN,
    metadata: {
      ...ALIEN.metadata,
      refreshError: "TMDB rejected the key",
      refreshErrorKind: "key_rejected" as const,
      tmdbDataExpired: true,
    },
  };
  await showCatalog([rejected]);

  const dialog = within(openDetails("Alien (1979)"));

  expect(
    dialog.getByText(
      "TMDB data expired. It will refresh once TMDB accepts the key in Account Settings.",
    ),
  ).toBeTruthy();
  expect(dialog.queryByText(/when TMDB is reachable/)).toBeNull();
});

it.each(["unreachable", "http", "unreadable", null] as const)(
  "says expired data refreshes when TMDB is reachable when its refresh failed of kind %s",
  async (refreshErrorKind) => {
    const expired = {
      ...ALIEN,
      metadata: {
        ...ALIEN.metadata,
        refreshError: refreshErrorKind && "TMDB answered HTTP 500",
        refreshErrorKind,
        tmdbDataExpired: true,
      },
    };
    await showCatalog([expired]);

    const dialog = within(openDetails("Alien (1979)"));

    expect(
      dialog.getByText(
        "TMDB data expired. It will refresh when TMDB is reachable.",
      ),
    ).toBeTruthy();
    expect(dialog.queryByText(/accepts the key/)).toBeNull();
  },
);

it("says when a matched item's TMDB data was last refreshed", async () => {
  await showCatalog([ALIEN]);

  const dialog = within(openDetails("Alien (1979)"));

  expect(dialog.getByText(/TMDB data refreshed/)).toBeTruthy();
  expect(dialog.queryByText(/TMDB data expired/)).toBeNull();
});

it("opens details without selecting the row, and Close returns to the list", async () => {
  await showCatalog([ALIEN]);

  openDetails("Alien (1979)");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Select Alien (1979)",
    }).checked,
  ).toBe(false);
  expect(screen.queryByText(NOTICE)).toBeNull();
});

it("retries an item's lookup and opens the progress dialog at enriching", async () => {
  const api = await showCatalog([OUTAGE]);
  const retry = scanStatus({
    kind: "retry",
    phase: "enriching",
    lookupCount: 1,
  });
  api.reply("/metadata/lookup-retries", retry, "POST", 202);
  api.reply("/media-roots/root/scan", retry);

  fireEvent.click(
    within(openDetails("Outage")).getByRole("button", { name: "Retry lookup" }),
  );
  const progress = await screen.findByRole("dialog", {
    name: "Looking up files on TMDB",
  });

  expect(within(progress).getByRole("status").textContent).toBe(
    "Looking up media on TMDB…",
  );
  expect(within(progress).getByText("0 of 1 looked up")).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "Media details" })).toBeNull();
  expect(api.requestsTo("/metadata/lookup-retries")).toMatchObject([
    { method: "POST", body: { scope: "item", mediaItemId: OUTAGE.id } },
  ]);
});

it("offers no lookup retry for an extra", async () => {
  await showCatalog([itemWith("Making of", { matchState: "extra" })]);

  const dialog = within(openDetails("Making of"));

  expect(dialog.queryByRole("button", { name: "Retry lookup" })).toBeNull();
  expect(
    dialog.queryByRole("button", { name: "Retry folder lookups" }),
  ).toBeNull();
});

it("flags a file changed since it was matched in the list and its details", async () => {
  await showCatalog([CHANGED]);

  expect(within(rowOf("Alien (1979)")).getByText("File changed")).toBeTruthy();
  const dialog = within(openDetails("Alien (1979)"));

  expect(dialog.getByRole("status").textContent).toBe(
    "File changed since it was matched",
  );
  expect(dialog.getByRole("button", { name: "Keep match" })).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Correct details…" })).toBeTruthy();
});

it("offers no Keep match for an unchanged file", async () => {
  await showCatalog([ALIEN]);

  const dialog = within(openDetails("Alien (1979)"));

  expect(dialog.queryByRole("button", { name: "Keep match" })).toBeNull();
  expect(dialog.queryByText("File changed since it was matched")).toBeNull();
});

it("keeps a changed file's match and shows the item without the flag", async () => {
  const api = await showCatalog([CHANGED]);
  const keep = `/metadata/matches/${encodeURIComponent(CHANGED.id)}/keep`;
  api.reply(keep, ALIEN, "POST");

  fireEvent.click(
    within(openDetails("Alien (1979)")).getByRole("button", {
      name: "Keep match",
    }),
  );

  const details = within(
    await screen.findByRole("dialog", { name: "Media details" }),
  );
  await waitFor(() =>
    expect(details.queryByText("File changed since it was matched")).toBeNull(),
  );
  expect(details.getByText("Matched")).toBeTruthy();
  expect(api.requestsTo(keep)).toMatchObject([{ method: "POST" }]);
});

it("clears a changed file's flag when the owner saves a correction", async () => {
  const api = await showCatalog([CHANGED]);
  const correction = `/metadata/corrections/${encodeURIComponent(CHANGED.id)}`;
  api.reply(
    correction,
    {
      ...ALIEN,
      metadata: {
        ...ALIEN.metadata,
        title: "Aliens",
        correctedFields: ["title"],
      },
    },
    "PATCH",
  );

  const form = openCorrection("Alien (1979)");
  type(form, "Title", "Aliens");
  fireEvent.click(form.getByRole("button", { name: "Save" }));

  const details = within(
    await screen.findByRole("dialog", { name: "Media details" }),
  );
  expect(details.queryByText("File changed since it was matched")).toBeNull();
  expect(api.requestsTo(correction)).toMatchObject([
    { method: "PATCH", body: { title: "Aliens" } },
  ]);
});

it("opens a show's breaks and comes back to its details", async () => {
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  const api = await showCatalog([ALIEN]);
  api.reply(
    `/media-items/${encodeURIComponent(ALIEN.id)}/breaks`,
    itemBreaks({ breakPoints: [breakPoint(600_000)] }),
  );

  const details = within(openDetails(ALIEN.title));
  fireEvent.click(details.getByRole("button", { name: "Breaks…" }));

  const breaks = within(await screen.findByRole("dialog", { name: "Breaks" }));
  expect(await breaks.findByRole("button", { name: "10:00" })).toBeTruthy();
  // Opened on one file, so there is no list to step through.
  expect(breaks.queryByRole("button", { name: "Next file" })).toBeNull();
  fireEvent.click(breaks.getByRole("button", { name: "Close" }));
  expect(
    await screen.findByRole("dialog", { name: "Media details" }),
  ).toBeTruthy();
});

it("offers no breaks for a clip or infomercial, which nothing airs inside", async () => {
  await showCatalog([
    { ...THING, clipType: "commercial" },
    { ...OUTAGE, clipType: "infomercial" },
  ]);

  for (const title of [THING.title, OUTAGE.title]) {
    const dialog = within(openDetails(title));
    expect(dialog.queryByRole("button", { name: "Breaks…" })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  }
});
