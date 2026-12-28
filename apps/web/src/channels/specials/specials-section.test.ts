// @vitest-environment jsdom
import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { displayTimeRange } from "../../controls/formatting/display-time.js";
import type { MediaCollectionSummary } from "../../http/contracts/collections.js";
import {
  adminFixtures,
  channelUnschedulable,
} from "../../testing/admin-fixtures.js";
import { BrowserApi } from "../../testing/browser-api.js";
import { chooseOption } from "../../testing/choose-option.js";
import { officeCollection } from "../../testing/collection-api.js";
import { pressEnter } from "../../testing/press-enter.js";
import type { Special, SpecialPreview } from "./contracts.js";
import { airtimeWords } from "./special-words.js";
import { SpecialsSection } from "./specials-section.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LIST = "/channels/one/reservations";
const PREVIEW = `${LIST}/preview`;
// Far enough ahead that the special has not started.
const START_LOCAL = "2099-06-01T20:00";
const START = new Date(START_LOCAL).toISOString();
const END = new Date("2099-06-01T21:30").toISOString();

// A preview that saving these settings would publish as shown.
const planned = (overrides: Partial<SpecialPreview> = {}): SpecialPreview => ({
  programmingRevision: 7,
  conflicts: [],
  startsAt: START,
  endsAt: END,
  endKind: "program_derived",
  beyondHorizon: false,
  programs: [
    {
      mediaItemId: "z",
      title: "Alpha",
      startsAt: START,
      endsAt: END,
      estimated: false,
    },
  ],
  offAirBefore: null,
  offAirInside: null,
  deferredProgram: null,
  resumesWith: { mediaItemId: "a", title: "Zulu", startsAt: END },
  ...overrides,
});

const saved: Special = {
  id: "special-1",
  channelId: "one",
  startsAt: START,
  endsAt: END,
  endKind: "program_derived",
  interrupts: false,
  source: { kind: "media_items", mediaItemIds: ["z"] },
  status: "upcoming",
};

// The section over a channel with `specials`, the fixture catalog, and
// its one collection, or `collections` instead.
function renderSection(
  specials: Special[] = [],
  collections: MediaCollectionSummary[] = adminFixtures.collections,
) {
  const api = new BrowserApi();
  api.reply(LIST, specials);
  api.reply("/media-collections", collections);
  api.reply("/media-items", { items: adminFixtures.media, total: 2 });
  vi.stubGlobal("fetch", api.fetch);
  render(
    createElement(SpecialsSection, {
      channelId: "one",
      visible: true,
      onDirtyChange: () => {},
    }),
  );
  return api;
}

// Opens a new special and sets its start.
async function startNewSpecial() {
  fireEvent.click(await screen.findByRole("button", { name: "New special…" }));
  fireEvent.change(screen.getByLabelText("Starts"), {
    target: { value: START_LOCAL },
  });
}

// The listed specials' rows, after the header row.
async function specialRows() {
  const table = await screen.findByRole("table", { name: "Channel specials" });
  return within(table).getAllByRole("row").slice(1);
}

// Opens a row's menu and reports which of its commands are offered.
function offeredCommands(row: HTMLElement): string[] {
  fireEvent.click(within(row).getByRole("button", { name: /^Actions for/ }));
  const offered = within(row)
    .getAllByRole<HTMLButtonElement>("menuitem")
    .filter((item) => !item.disabled)
    .map((item) => item.textContent ?? "");
  // Closes the menu again, so another row's can open.
  fireEvent.click(within(row).getByRole("button", { name: /^Actions for/ }));
  return offered;
}

// Runs one command from a row's menu.
function chooseRowCommand(row: HTMLElement, command: string) {
  fireEvent.click(within(row).getByRole("button", { name: /^Actions for/ }));
  fireEvent.click(within(row).getByRole("menuitem", { name: command }));
}

// The body of the last request sent to `path` with `method`.
function lastBody(api: BrowserApi, path: string, method: string) {
  return api
    .requestsTo(path)
    .filter((request) => request.method === method)
    .at(-1)?.body as Record<string, unknown> | undefined;
}

// Previews a new media-item special whose server answer is `preview`.
async function previewSpecial(preview: SpecialPreview) {
  const api = renderSection();
  await startNewSpecial();
  await screen.findByRole("option", { name: "Alpha" });
  fireEvent.change(screen.getByLabelText("Program 1"), {
    target: { value: "z" },
  });
  api.reply(PREVIEW, preview, "POST");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  const region = await screen.findByRole("region", { name: "Special preview" });
  return { api, preview: region };
}

it("previews media items in order and saves exactly what was previewed", async () => {
  const { api, preview } = await previewSpecial(planned());

  expect(within(preview).getByText(/Alpha/)).toBeTruthy();
  expect(within(preview).getByText(/resumes with Zulu/)).toBeTruthy();
  expect(lastBody(api, PREVIEW, "POST")).toEqual({
    startsAt: START,
    endsAt: null,
    interrupts: false,
    source: { kind: "media_items", mediaItemIds: ["z"] },
  });
  api.reply(LIST, saved, "POST", 201);
  fireEvent.click(screen.getByRole("button", { name: "Save special" }));
  await waitFor(() => expect(lastBody(api, LIST, "POST")).toBeDefined());
  expect(lastBody(api, LIST, "POST")).toEqual({
    startsAt: START,
    endsAt: null,
    interrupts: false,
    source: { kind: "media_items", mediaItemIds: ["z"] },
    expectedProgrammingRevision: 7,
    requestKey: expect.any(String),
  });
});

it("presses Preview with Enter in Starts, then Save special once a preview is current", async () => {
  const api = renderSection();
  await startNewSpecial();
  await screen.findByRole("option", { name: "Alpha" });
  fireEvent.change(screen.getByLabelText("Program 1"), {
    target: { value: "z" },
  });
  api.reply(PREVIEW, planned(), "POST");
  pressEnter(screen.getByLabelText<HTMLInputElement>("Starts"));
  await screen.findByRole("region", { name: "Special preview" });
  expect(api.requestsTo(PREVIEW)).toHaveLength(1);
  expect(lastBody(api, LIST, "POST")).toBeUndefined();

  api.reply(LIST, saved, "POST", 201);
  pressEnter(screen.getByLabelText<HTMLInputElement>("Starts"));
  await waitFor(() => expect(lastBody(api, LIST, "POST")).toBeDefined());
  expect(lastBody(api, LIST, "POST")).toMatchObject({
    startsAt: START,
    expectedProgrammingRevision: 7,
  });
  expect(api.requestsTo(PREVIEW)).toHaveLength(1);
});

it("searches with Enter in Find media, never saving or previewing again", async () => {
  const { api } = await previewSpecial(planned());
  api.reply(LIST, saved, "POST", 201);

  pressEnter(screen.getByLabelText<HTMLInputElement>("Find media"));
  await act(async () => {});
  expect(lastBody(api, LIST, "POST")).toBeUndefined();
  expect(api.requestsTo(PREVIEW)).toHaveLength(1);
  expect(screen.getByRole("region", { name: "Special preview" })).toBeTruthy();
});

it("holds Save special while a new preview loads, so neither Enter nor a click saves the one it replaces", async () => {
  const { api } = await previewSpecial(planned());
  api.hold(PREVIEW, "POST");
  api.reply(LIST, saved, "POST", 201);

  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await waitFor(() => expect(api.requestsTo(PREVIEW)).toHaveLength(2));
  const save = screen.getByRole<HTMLButtonElement>("button", {
    name: "Save special",
  });
  expect(save.disabled).toBe(true);
  pressEnter(screen.getByLabelText<HTMLInputElement>("Starts"));
  fireEvent.click(save);
  await act(async () => {});
  expect(lastBody(api, LIST, "POST")).toBeUndefined();

  api.release(PREVIEW, planned(), "POST");
  await waitFor(() => expect(save.disabled).toBe(false));
});

it("previews again from Preview while a preview is current, never saving", async () => {
  const { api } = await previewSpecial(planned());

  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await waitFor(() => expect(api.requestsTo(PREVIEW)).toHaveLength(2));
  expect(lastBody(api, LIST, "POST")).toBeUndefined();
});

it("words the gaps around a special as Off air, as the guide does", async () => {
  const gapStart = new Date("2099-06-01T19:40").toISOString();
  const gapEnd = new Date("2099-06-01T20:30").toISOString();
  const { preview } = await previewSpecial(
    planned({
      offAirBefore: { startsAt: gapStart, endsAt: START },
      offAirInside: { startsAt: gapEnd, endsAt: END },
    }),
  );

  expect(
    within(preview).getByText(
      `Off air before it: ${displayTimeRange(gapStart, START)}.`,
    ),
  ).toBeTruthy();
  expect(
    within(preview).getByText(
      `Off air inside it: ${displayTimeRange(gapEnd, END)}.`,
    ),
  ).toBeTruthy();
  expect(preview.textContent).not.toMatch(/off_air/i);
});

it("says the channel is off air for the whole range when no program fits", async () => {
  const { preview } = await previewSpecial(planned({ programs: [] }));

  expect(
    within(preview).getByText(
      "No program fits; the channel is off air for the whole range.",
    ),
  ).toBeTruthy();
  expect(preview.textContent).not.toMatch(/off_air/i);
});

it("says to add shows when the channel cannot air for want of any, never the server's sentence", async () => {
  const api = renderSection();
  await startNewSpecial();
  await screen.findByRole("option", { name: "Alpha" });
  fireEvent.change(screen.getByLabelText("Program 1"), {
    target: { value: "z" },
  });
  api.reply(
    PREVIEW,
    channelUnschedulable("no_programming_assignment", {
      programmingRevision: 7,
    }),
    "POST",
    409,
  );

  fireEvent.click(screen.getByRole("button", { name: "Preview" }));

  expect((await screen.findByRole("alert")).textContent).toBe(
    "This channel has no shows yet. Add shows on the Lineup tab.",
  );
  expect(screen.queryByText(/cannot generate/)).toBeNull();
  expect(screen.queryByRole("region", { name: "Special preview" })).toBeNull();
});

it("saves a collection block with its explicit end", async () => {
  const api = renderSection();
  await startNewSpecial();
  fireEvent.click(screen.getByLabelText("A collection, until a set end"));
  fireEvent.change(screen.getByLabelText("Ends"), {
    target: { value: "2099-06-01T21:30" },
  });
  await screen.findByRole("option", { name: "Favorites" });
  fireEvent.change(screen.getByLabelText("Collection"), {
    target: { value: "favorites" },
  });
  api.reply(PREVIEW, planned({ endKind: "explicit" }), "POST");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByRole("region", { name: "Special preview" });
  api.reply(LIST, saved, "POST", 201);

  fireEvent.click(screen.getByRole("button", { name: "Save special" }));

  await waitFor(() =>
    expect(lastBody(api, LIST, "POST")).toMatchObject({
      endsAt: END,
      source: {
        kind: "collection",
        mediaCollectionId: "favorites",
        playbackMode: "chronological",
      },
    }),
  );
});

it("shows the problem and Refresh in the editor when the collection list cannot be read", async () => {
  const api = new BrowserApi();
  api.reply(LIST, []);
  api.reply(
    "/media-collections",
    { error: { code: "internal_error", message: "Database locked" } },
    "GET",
    500,
  );
  vi.stubGlobal("fetch", api.fetch);
  render(
    createElement(SpecialsSection, {
      channelId: "one",
      visible: true,
      onDirtyChange: () => {},
    }),
  );
  await startNewSpecial();
  fireEvent.click(screen.getByLabelText("A collection, until a set end"));
  const editor = screen.getByRole("dialog");

  expect((await within(editor).findByRole("alert")).textContent).toBe(
    "kraziTV hit a problem it could not recover from. Try again; if it keeps happening, check the kraziTV log.",
  );
  expect(within(editor).queryByLabelText("Collection")).toBeNull();
  expect(within(editor).queryByText("Choose a collection")).toBeNull();

  api.reply("/media-collections", adminFixtures.collections);
  fireEvent.click(within(editor).getByRole("button", { name: "Refresh" }));
  expect(
    await within(editor).findByRole("option", { name: "Favorites" }),
  ).toBeTruthy();
  expect(within(editor).queryByRole("button", { name: "Refresh" })).toBeNull();
});

it("narrows the collection list by collection type, keeping the chosen collection listed", async () => {
  renderSection([], [...adminFixtures.collections, officeCollection]);
  await startNewSpecial();
  fireEvent.click(screen.getByLabelText("A collection, until a set end"));
  await screen.findByRole("option", { name: "The Office" });
  const collection = screen.getByLabelText<HTMLSelectElement>("Collection");
  const listed = () =>
    Array.from(collection.options, (option) => option.textContent);
  expect(listed()).toEqual(["Choose a collection", "Favorites", "The Office"]);
  chooseOption(collection, "Favorites");

  chooseOption(screen.getByLabelText("Collection type"), "TV series (1)");
  expect(listed()).toEqual(["Choose a collection", "Favorites", "The Office"]);
  chooseOption(collection, "The Office");
  expect(listed()).toEqual(["Choose a collection", "The Office"]);
});

it("previews a collection from the beginning without random and saves the list it resolves to", async () => {
  const api = renderSection();
  await startNewSpecial();
  fireEvent.click(screen.getByLabelText("A collection, from the start"));
  await screen.findByRole("option", { name: "Favorites" });
  fireEvent.change(screen.getByLabelText("Collection"), {
    target: { value: "favorites" },
  });
  fireEvent.change(screen.getByLabelText("Play order"), {
    target: { value: "release" },
  });
  expect(screen.queryByRole("option", { name: "Random" })).toBeNull();
  api.reply(PREVIEW, planned({ mediaItemIds: ["a", "z"] }), "POST");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByRole("region", { name: "Special preview" });
  api.reply(LIST, saved, "POST", 201);

  fireEvent.click(screen.getByRole("button", { name: "Save special" }));

  expect(lastBody(api, PREVIEW, "POST")).toMatchObject({
    source: {
      kind: "collection_from_beginning",
      mediaCollectionId: "favorites",
      playbackMode: "release",
    },
  });
  await waitFor(() =>
    expect(lastBody(api, LIST, "POST")).toMatchObject({
      source: { kind: "media_items", mediaItemIds: ["a", "z"] },
    }),
  );
});

it("asks for a fresh preview when the schedule changed since the preview", async () => {
  const api = renderSection();
  await startNewSpecial();
  api.reply(PREVIEW, planned(), "POST");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByRole("region", { name: "Special preview" });
  api.reply(
    LIST,
    { error: { code: "preview_stale", message: "The schedule changed" } },
    "POST",
    409,
  );

  fireEvent.click(screen.getByRole("button", { name: "Save special" }));

  await screen.findByText(/Preview again before saving/);
  expect(screen.queryByRole("region", { name: "Special preview" })).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Save special" })
      .disabled,
  ).toBe(true);
});

it("names the special an overlap conflict hits by its airtime, never its ID", async () => {
  const api = renderSection();
  await startNewSpecial();
  api.reply(
    PREVIEW,
    {
      programmingRevision: 7,
      commitment: "exact",
      conflicts: [
        {
          code: "reservation_overlap",
          message: "The range overlaps another reservation",
          reservationId: "special-9",
          startsAt: START,
          endsAt: END,
        },
      ],
    },
    "POST",
  );

  fireEvent.click(screen.getByRole("button", { name: "Preview" }));

  const conflicts = await screen.findByRole("alert", {
    name: "Special conflicts",
  });
  expect(conflicts.textContent).toContain(
    `It overlaps the special airing ${airtimeWords({ startsAt: START, endsAt: END })}.`,
  );
  expect(conflicts.textContent).not.toMatch(/special-9|reservation/);
});

it("shows a start more than a year ahead as a conflict and offers no save", async () => {
  const api = renderSection();
  await startNewSpecial();
  api.reply(
    PREVIEW,
    {
      programmingRevision: 7,
      commitment: "exact",
      conflicts: [
        {
          code: "reservation_too_far",
          message: "A special can start at most a year ahead",
        },
      ],
    },
    "POST",
  );

  fireEvent.click(screen.getByRole("button", { name: "Preview" }));

  const conflicts = await screen.findByRole("alert", {
    name: "Special conflicts",
  });
  expect(within(conflicts).getByText(/at most a year ahead/)).toBeTruthy();
  expect(
    screen.queryByRole("radiogroup", { name: "What is airing now" }),
  ).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Save special" })
      .disabled,
  ).toBe(true);
});

it("edits and cancels a special before it starts, and only then", async () => {
  const started: Special = {
    ...saved,
    id: "special-0",
    startsAt: "2020-01-01T00:00:00.000Z",
    endsAt: "2020-01-01T01:00:00.000Z",
    status: "ended",
  };
  const api = renderSection([started, saved]);
  const [startedRow, laterRow] = await specialRows();
  if (startedRow === undefined || laterRow === undefined) {
    throw new Error("Both specials should be listed");
  }
  expect(within(startedRow).getByText("Ended")).toBeTruthy();
  expect(offeredCommands(startedRow)).toEqual([]);

  chooseRowCommand(laterRow, "Edit…");
  expect(screen.getByLabelText<HTMLInputElement>("Starts").value).toBe(
    START_LOCAL,
  );
  api.reply(PREVIEW, planned({ programmingRevision: 9 }), "POST");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByRole("region", { name: "Special preview" });
  api.reply(`${LIST}/special-1`, saved, "PATCH");
  fireEvent.click(screen.getByRole("button", { name: "Save special" }));
  await waitFor(() =>
    expect(lastBody(api, `${LIST}/special-1`, "PATCH")).toEqual({
      startsAt: START,
      endsAt: null,
      interrupts: false,
      source: { kind: "media_items", mediaItemIds: ["z"] },
      expectedProgrammingRevision: 9,
    }),
  );
  // The edit's preview leaves the special it replaces out.
  expect(lastBody(api, PREVIEW, "POST")).toMatchObject({
    replacesReservationId: "special-1",
  });

  api.reply(`${LIST}/special-1`, undefined, "DELETE", 204);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Save special" })).toBeNull(),
  );
  const [, upcomingRow] = await specialRows();
  if (upcomingRow === undefined) throw new Error("The special should stay");
  chooseRowCommand(upcomingRow, "Cancel special…");
  const confirm = screen.getByRole("dialog", { name: "Cancel special" });
  fireEvent.click(
    within(confirm).getByRole("button", { name: "Cancel special" }),
  );
  await waitFor(() =>
    expect(
      api
        .requestsTo(`${LIST}/special-1`)
        .some((request) => request.method === "DELETE"),
    ).toBe(true),
  );
});

it("drops a preview that answers after an edit, so it never pairs with other settings", async () => {
  const api = renderSection();
  await startNewSpecial();
  api.hold(PREVIEW, "POST");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  fireEvent.change(screen.getByLabelText("Starts"), {
    target: { value: "2099-06-02T20:00" },
  });

  api.release(PREVIEW, planned(), "POST");

  await waitFor(() => expect(api.requestsTo(PREVIEW)).toHaveLength(1));
  expect(screen.queryByRole("region", { name: "Special preview" })).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Save special" })
      .disabled,
  ).toBe(true);
});

it("clears a stale save's message once a fresh preview arrives, and saves it under a new key", async () => {
  const api = renderSection();
  await startNewSpecial();
  api.reply(PREVIEW, planned(), "POST");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByRole("region", { name: "Special preview" });
  api.reply(
    LIST,
    { error: { code: "preview_stale", message: "The schedule changed" } },
    "POST",
    409,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save special" }));
  await screen.findByText(/Preview again before saving/);
  const firstKey = lastBody(api, LIST, "POST")?.requestKey;

  api.reply(PREVIEW, planned({ programmingRevision: 8 }), "POST");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByRole("region", { name: "Special preview" });

  expect(screen.queryByText(/Preview again before saving/)).toBeNull();
  expect(screen.queryByText("The schedule changed")).toBeNull();
  api.reply(LIST, saved, "POST", 201);
  fireEvent.click(screen.getByRole("button", { name: "Save special" }));
  await waitFor(() =>
    expect(lastBody(api, LIST, "POST")?.expectedProgrammingRevision).toBe(8),
  );
  expect(lastBody(api, LIST, "POST")?.requestKey).not.toBe(firstKey);
});

describe("what is airing now", () => {
  const AIRING_ENDS = new Date("2099-06-01T20:25").toISOString();
  const crossing = {
    programmingRevision: 7,
    commitment: "exact",
    conflicts: [
      {
        code: "reservation_crosses_airing",
        message: "A reservation cannot start before what is airing ends",
        airingEndsAt: AIRING_ENDS,
      },
    ],
  };

  // Previews a new special whose start crosses what airs, offering the choice.
  async function crossingPreview(api: BrowserApi) {
    await startNewSpecial();
    api.reply(PREVIEW, crossing, "POST");
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    return screen.findByRole("radiogroup", { name: "What is airing now" });
  }

  it("lets what airs finish, starting the special when it ends", async () => {
    const api = renderSection();
    const choice = await crossingPreview(api);
    api.reply(PREVIEW, planned({ startsAt: AIRING_ENDS }), "POST");

    fireEvent.click(within(choice).getByLabelText("Let it finish"));

    await screen.findByRole("region", { name: "Special preview" });
    expect(lastBody(api, PREVIEW, "POST")).toMatchObject({
      startsAt: AIRING_ENDS,
      interrupts: false,
    });
    api.reply(LIST, saved, "POST", 201);
    fireEvent.click(screen.getByRole("button", { name: "Save special" }));
    await waitFor(() =>
      expect(lastBody(api, LIST, "POST")).toMatchObject({
        startsAt: AIRING_ENDS,
        interrupts: false,
      }),
    );
  });

  it("stops what airs at the special's start", async () => {
    const api = renderSection();
    const choice = await crossingPreview(api);
    api.reply(PREVIEW, planned(), "POST");

    fireEvent.click(
      within(choice).getByLabelText("Stop it at the special's start"),
    );

    await screen.findByRole("region", { name: "Special preview" });
    expect(lastBody(api, PREVIEW, "POST")).toMatchObject({
      startsAt: START,
      interrupts: true,
    });
    expect(
      within(choice).getByText(/cut straight into the special/),
    ).toBeTruthy();
  });

  it("starts the special now, cutting what airs", async () => {
    const api = renderSection();
    const choice = await crossingPreview(api);
    api.reply(PREVIEW, planned(), "POST");

    fireEvent.click(within(choice).getByRole("button", { name: "Start now" }));

    await screen.findByRole("region", { name: "Special preview" });
    expect(lastBody(api, PREVIEW, "POST")).toMatchObject({
      startsAt: "now",
      interrupts: true,
    });
  });
});

describe("ending a running special early", () => {
  const running: Special = {
    ...saved,
    startsAt: "2020-01-01T00:00:00.000Z",
    endsAt: END,
    status: "running",
  };
  const END_URL = `${LIST}/special-1/end`;

  it.each([
    { choice: "Let it finish", body: { after: "airing" } },
    { choice: "Stop it now", body: { endsAt: "now" } },
  ])("sends $choice", async ({ choice, body }) => {
    const api = renderSection([running]);
    const [row] = await specialRows();
    if (row === undefined) throw new Error("The special should be listed");
    chooseRowCommand(row, "End early…");
    const dialog = screen.getByRole("dialog", {
      name: "End this special early",
    });
    api.reply(END_URL, running, "POST");

    fireEvent.click(within(dialog).getByLabelText(choice));
    fireEvent.click(
      within(dialog).getByRole("button", { name: "End special" }),
    );

    await waitFor(() => expect(lastBody(api, END_URL, "POST")).toEqual(body));
  });

  it("stops it at a chosen time", async () => {
    const api = renderSection([running]);
    const [row] = await specialRows();
    if (row === undefined) throw new Error("The special should be listed");
    chooseRowCommand(row, "End early…");
    const dialog = screen.getByRole("dialog", {
      name: "End this special early",
    });
    api.reply(END_URL, running, "POST");

    fireEvent.click(within(dialog).getByLabelText("Stop it at"));
    fireEvent.change(within(dialog).getByLabelText("Ends at"), {
      target: { value: "2099-06-01T20:40" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "End special" }),
    );

    await waitFor(() =>
      expect(lastBody(api, END_URL, "POST")).toEqual({
        endsAt: new Date("2099-06-01T20:40").toISOString(),
      }),
    );
  });

  it("offers no End early for a special that has not started", async () => {
    renderSection([saved]);
    const [row] = await specialRows();
    if (row === undefined) throw new Error("The special should be listed");
    expect(offeredCommands(row)).toEqual(["Edit…", "Cancel special…"]);
  });

  it("trusts the server's status over the browser's clock", async () => {
    // By this browser's clock the first has not started and the second is
    // long over; the server, whose clock decides, says otherwise.
    renderSection([
      { ...saved, id: "ahead", status: "running" },
      {
        ...saved,
        id: "behind",
        startsAt: "2020-01-01T00:00:00.000Z",
        endsAt: "2020-01-01T01:00:00.000Z",
        status: "upcoming",
      },
    ]);
    const [ahead, behind] = await specialRows();
    if (ahead === undefined || behind === undefined) {
      throw new Error("Both specials should be listed");
    }

    expect(within(ahead).getByText("On air")).toBeTruthy();
    expect(offeredCommands(ahead)).toEqual(["End early…"]);
    expect(within(behind).getByText("Upcoming")).toBeTruthy();
    expect(offeredCommands(behind)).toEqual(["Edit…", "Cancel special…"]);
  });
});

it("lists what each special airs by name: its programs, or its collection and play order", async () => {
  const api = renderSection([
    { ...saved, source: { kind: "media_items", mediaItemIds: ["z", "a"] } },
    {
      ...saved,
      id: "special-2",
      source: {
        kind: "collection",
        mediaCollectionId: "favorites",
        playbackMode: "random",
      },
    },
  ]);
  api.reply("/media-items/z", adminFixtures.media[0]);
  api.reply("/media-items/a", adminFixtures.media[1]);

  const [items, collection] = await specialRows();
  if (items === undefined || collection === undefined) {
    throw new Error("Both specials should be listed");
  }
  expect(await within(items).findByText("Alpha, Zulu")).toBeTruthy();
  expect(
    await within(collection).findByText("Favorites · Random"),
  ).toBeTruthy();
});
