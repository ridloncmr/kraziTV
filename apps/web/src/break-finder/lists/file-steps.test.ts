// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  breakScanStatus,
  itemBreaks,
  listedBreakFile,
} from "../../testing/break-scan-fixtures.js";
import { BrowserApi } from "../../testing/browser-api.js";
import { elapse } from "../../testing/fake-time.js";
import { BreakFinderApp } from "../break-finder-app.js";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const numbered = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => `E${from + index}`);

/** Opens the checked files over a server that pages through `library`. */
async function openChecked(library: string[]) {
  const server = { files: library };
  const api = new BrowserApi();
  api.reply("/break-scan", breakScanStatus());
  api.handle("/break-scan/files", ({ query }) => {
    const offset = Number(query.get("offset"));
    const page = server.files.slice(
      offset,
      offset + Number(query.get("limit")),
    );
    return api.response({
      items: page.map((title) => listedBreakFile(title)),
      total: server.files.length,
    });
  });
  for (const title of [...library, "New"])
    api.reply(`/media-items/${title}/breaks`, itemBreaks());
  vi.stubGlobal("fetch", api.fetch);
  render(createElement(BreakFinderApp, { visible: true }));
  await elapse(0);
  await press("tab", /^Checked/);
  return { server, api };
}

/** Presses a control and lets the server answer. */
async function press(role: "tab" | "button", name: string | RegExp) {
  fireEvent.click(screen.getByRole(role, { name }));
  await elapse(0);
}

/** The file the dialog shows. */
const shown = () =>
  /^E\d+/.exec(screen.getByRole("dialog").querySelector("p")!.textContent)?.[0];
const isDisabled = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name }).disabled;

it("opens a row's breaks and steps through the list, over its pages", async () => {
  await openChecked(numbered(100, 52));
  await press("button", "E148");
  expect(shown()).toBe("E148");
  await press("button", "Next file");
  await press("button", "Next file");
  expect(shown()).toBe("E150");
  await press("button", "Next file");
  expect(shown()).toBe("E151");
  expect(isDisabled("Next file")).toBe(true);
  await press("button", "Previous file");
  expect(shown()).toBe("E150");
  await press("button", "Close");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opens a row by a click anywhere but on its button", async () => {
  await openChecked(["E1"]);
  fireEvent.click(screen.getByRole("button", { name: "E1" }).closest("tr")!);
  await elapse(0);
  expect(shown()).toBe("E1");
});

it("keeps the owner's place when a file moves to the top or leaves the list", async () => {
  const library = numbered(100, 60);
  const { server } = await openChecked(library);
  await press("button", "E149");
  // Checked again, so it is the newest, after another that finished.
  server.files = ["E149", "New", ...library.filter((name) => name !== "E149")];
  await press("button", "Next file");
  expect(shown()).toBe("E150");
  await press("button", "Previous file");
  expect(shown()).toBe("E149");
});

it("goes on to the next file when edits took the ones before it out of the list", async () => {
  const library = numbered(100, 60);
  const { server } = await openChecked(library);
  await press("button", "E149");
  server.files = library.slice(50);
  await press("button", "Next file");
  expect(shown()).toBe("E150");
});

it("steps back over the start of a later page", async () => {
  const library = numbered(100, 60);
  const { server } = await openChecked(library);
  await press("button", "Next");
  await press("button", "E150");
  // Checked again, so it is now the newest.
  server.files = ["E150", ...library.filter((name) => name !== "E150")];
  await press("button", "Previous file");
  expect(shown()).toBe("E149");
  await press("button", "Next file");
  expect(shown()).toBe("E150");
});

it("starts and ends with nothing further to step to", async () => {
  await openChecked(["E1"]);
  await press("button", "E1");
  expect(isDisabled("Previous file")).toBe(true);
  expect(isDisabled("Next file")).toBe(true);
});

it.each([
  ["Next file", "E150"],
  ["Previous file", "E148"],
])(
  "keeps the focus in the dialog when %s is switched off at the end of the list",
  async (name, last) => {
    const library = [last, "E149"].sort();
    await openChecked(library);
    await press("button", "E149");
    screen.getByRole("button", { name }).focus();
    await press("button", name);
    expect(shown()).toBe(last);
    expect(isDisabled(name)).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
  },
);

it("steps on from the page a row was opened on while another was being read", async () => {
  const { api } = await openChecked(numbered(100, 160));
  const answer = (from: number) => ({
    items: numbered(from, 100).map((title) => listedBreakFile(title)),
    total: 160,
  });
  api.hold("/break-scan/files");
  await press("button", "Next");
  await press("button", "E149");
  await press("button", "Next file");
  expect(api.requestsTo("/break-scan/files").at(-1)!.query.get("offset")).toBe(
    "0",
  );
  api.release("/break-scan/files", answer(100));
  await elapse(0);
  expect(shown()).toBe("E150");
});
