import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import type { MediaItem } from "../http/contracts/media.js";
import type { SuggestionGroup } from "../http/contracts/clip-type-suggestions.js";
import type { ReviewStep } from "../http/contracts/metadata.js";
import { MediaLibraryApp } from "../media-library/media-library-app.js";
import {
  DISC_TRACK,
  SOME_SHOW_SEARCH,
  TRACK_FOLDER,
  TRACK_PROPOSAL,
} from "./admin-fixtures.js";
import { BrowserApi } from "./browser-api.js";
import { serveSuggestions } from "./suggestion-api.js";

/**
 * Renders Media Library over a catalog of `items`, no media roots, and
 * `steps` and `suggestions` waiting for review, and returns the API so a test
 * can add routes.
 */
export async function showMediaLibrary(
  items: MediaItem[],
  steps: ReviewStep[] = [],
  suggestions: SuggestionGroup[] = [],
) {
  const api = new BrowserApi();
  api.reply("/media-roots", []);
  api.reply("/media-items", { items, total: items.length });
  api.reply("/metadata/match-reviews", { steps });
  serveSuggestions(api, suggestions);
  vi.stubGlobal("fetch", api.fetch);
  render(
    createElement(MediaLibraryApp, {
      visible: true,
      openProgram: vi.fn(),
      onMediaRootsChanged: vi.fn(),
    }),
  );
  await screen.findByText(items[0].title);
  return api;
}

/** Opens an item's details through its list action, without selecting its row. */
export function openMediaDetails(title: string) {
  fireEvent.click(screen.getByRole("button", { name: `Details for ${title}` }));
  return screen.getByRole("dialog", { name: "Media details" });
}

/** Opens an item's details, then its correction form. */
export function openCorrection(title: string) {
  fireEvent.click(
    within(openMediaDetails(title)).getByRole("button", {
      name: "Correct details…",
    }),
  );
  return within(screen.getByRole("dialog", { name: "Correct details" }));
}

/** Replaces a labeled field's text in the correction form. */
export function typeCorrection(
  form: ReturnType<typeof openCorrection>,
  label: string,
  value: string,
) {
  fireEvent.change(form.getByLabelText(label), { target: { value } });
}

const MAPPING = `/metadata/track-mappings/${encodeURIComponent(DISC_TRACK.id)}`;

/** Shows the library with DISC_TRACK, its folder readable, and opens the mapping. */
export async function openMapping() {
  const api = await showMediaLibrary([DISC_TRACK]);
  api.reply(MAPPING, TRACK_FOLDER);
  api.reply("/metadata/series-search", SOME_SHOW_SEARCH);
  api.reply(`${MAPPING}/proposal`, TRACK_PROPOSAL);
  const details = within(openMediaDetails(DISC_TRACK.title));
  fireEvent.click(
    await details.findByRole("button", { name: "Map tracks to episodes…" }),
  );
  const dialog = within(
    await screen.findByRole("dialog", { name: "Map tracks to episodes" }),
  );
  return { api, dialog };
}
