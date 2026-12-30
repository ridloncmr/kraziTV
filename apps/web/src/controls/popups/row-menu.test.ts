// @vitest-environment jsdom
import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { pressKey } from "../../testing/press-key.js";
import { RowMenu } from "./row-menu.js";

afterEach(cleanup);

// Renders a menu of Enable, a disabled Scan, and Delete…, returning their spies.
function renderMenu() {
  const enable = vi.fn();
  const remove = vi.fn();
  render(
    createElement(RowMenu, {
      label: "Actions for /media",
      items: [
        { label: "Enable", onSelect: enable },
        { label: "Scan", disabled: true, onSelect: vi.fn() },
        { label: "Delete…", onSelect: remove },
      ],
    }),
  );
  const trigger = screen.getByRole("button", { name: "Actions for /media" });
  return { enable, remove, trigger };
}

it("opens on the first enabled command and closes after running one", () => {
  const { enable, trigger } = renderMenu();
  expect(screen.queryByRole("menu")).toBeNull();

  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(
    screen.getByRole("menuitem", { name: "Enable" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Enable" }));

  expect(enable).toHaveBeenCalledOnce();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("moves among enabled commands with the arrow keys, skipping a disabled one", () => {
  const { trigger } = renderMenu();
  fireEvent.click(trigger);
  const menu = screen.getByRole("menu");

  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement?.textContent).toBe("Delete…");
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement?.textContent).toBe("Enable");
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement?.textContent).toBe("Delete…");
});

it("jumps to the first and last enabled commands with Home and End, never onto a disabled one", () => {
  render(
    createElement(RowMenu, {
      label: "Actions for /media",
      items: [
        { label: "Enable", onSelect: vi.fn() },
        { label: "Rename", onSelect: vi.fn() },
        { label: "Delete…", onSelect: vi.fn() },
        { label: "Scan", disabled: true, onSelect: vi.fn() },
      ],
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Actions for /media" }));

  pressKey("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Rename");
  pressKey("End");
  expect(document.activeElement?.textContent).toBe("Delete…");
  pressKey("Home");
  expect(document.activeElement?.textContent).toBe("Enable");
  pressKey("End");
  pressKey("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Enable");
});

it("closes on Escape with focus back on the trigger, and on a press outside", () => {
  const { remove, trigger } = renderMenu();
  fireEvent.click(trigger);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);

  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(remove).not.toHaveBeenCalled();
});

it("still opens and runs commands in a browser without popovers", () => {
  const showPopover = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "showPopover",
  )!;
  Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
  try {
    const { enable, trigger } = renderMenu();
    fireEvent.click(trigger);
    // jsdom hides an unopened popover; a browser without them ignores the attribute.
    const entry = screen.getByRole("menuitem", {
      name: "Enable",
      hidden: true,
    });
    expect(document.activeElement).toBe(entry);
    fireEvent.click(entry);
    expect(enable).toHaveBeenCalledOnce();
  } finally {
    Object.defineProperty(HTMLElement.prototype, "showPopover", showPopover);
  }
});

it("closes when the keyboard moves focus elsewhere, leaving focus there", () => {
  const { trigger } = renderMenu();
  const elsewhere = document.body.appendChild(document.createElement("button"));
  try {
    fireEvent.click(trigger);
    act(() => trigger.focus());
    expect(screen.getByRole("menu")).toBeTruthy();

    act(() => elsewhere.focus());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  } finally {
    elsewhere.remove();
  }
});

it("stays open when a press inside it gives focus to something around it", () => {
  const { enable, trigger } = renderMenu();
  const around = document.body.appendChild(document.createElement("button"));
  try {
    fireEvent.click(trigger);
    const entry = screen.getByRole("menuitem", { name: "Enable" });
    fireEvent.pointerDown(entry);
    act(() => around.focus());
    fireEvent.click(entry);
    expect(enable).toHaveBeenCalledOnce();

    // The button closes the menu rather than reopening one its press closed.
    fireEvent.click(trigger);
    fireEvent.pointerDown(trigger);
    act(() => around.focus());
    fireEvent.click(trigger);
    expect(screen.queryByRole("menu")).toBeNull();
  } finally {
    around.remove();
  }
});

it("closes when the keyboard leaves it after a press inside that ran nothing", () => {
  const { enable, trigger } = renderMenu();
  const elsewhere = document.body.appendChild(document.createElement("button"));
  try {
    fireEvent.click(trigger);
    // Released elsewhere, so no click follows and the menu stays open.
    fireEvent.pointerDown(screen.getByRole("menuitem", { name: "Enable" }));
    pressKey("Tab");
    act(() => elsewhere.focus());

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
    expect(enable).not.toHaveBeenCalled();
  } finally {
    elsewhere.remove();
  }
});
