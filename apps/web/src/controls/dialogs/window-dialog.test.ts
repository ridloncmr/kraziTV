// @vitest-environment jsdom
import { createElement, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { WindowDialog, WindowDialogFrame } from "./window-dialog.js";

afterEach(cleanup);

// A program page with one opener, rendered inside a window frame.
function Program({ busy = false }: { busy?: boolean }) {
  const [open, setOpen] = useState(false);
  return createElement(
    "div",
    null,
    createElement("button", { onClick: () => setOpen(true) }, "Open"),
    open &&
      createElement(WindowDialog, {
        title: "New thing",
        busy,
        onClose: () => setOpen(false),
        children: createElement("input", { "aria-label": "Thing name" }),
      }),
  );
}

function renderFramed(busy?: boolean) {
  const view = render(
    createElement(WindowDialogFrame, null, createElement(Program, { busy })),
  );
  const content = view.container.querySelector(".window-content")!;
  const layer = view.container.querySelector(".window-dialog-layer")!;
  return { content, layer };
}

it("renders into the window's fixed layer and makes only the content inert", () => {
  const { content, layer } = renderFramed();
  const opener = screen.getByRole("button", { name: "Open" });
  opener.focus();
  fireEvent.click(opener);

  const dialog = screen.getByRole("dialog", { name: "New thing" });
  expect(layer.contains(dialog)).toBe(true);
  expect(content.contains(dialog)).toBe(false);
  expect(content.hasAttribute("inert")).toBe(true);
  expect(document.activeElement).toBe(screen.getByLabelText("Thing name"));

  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(content.hasAttribute("inert")).toBe(false);
  expect(document.activeElement).toBe(opener);
});

// A framed dialog that closes by itself, as after a write, beside another window's field.
function renderClosingDialog() {
  const page = (open: boolean) =>
    createElement(
      "div",
      null,
      createElement("input", { "aria-label": "Other window" }),
      createElement(
        WindowDialogFrame,
        null,
        createElement("button", null, "Open"),
        open &&
          createElement(WindowDialog, {
            title: "Saving",
            busy: true,
            onClose: () => undefined,
            children: createElement("input", { "aria-label": "Thing name" }),
          }),
      ),
    );
  const view = render(page(false));
  const opener = screen.getByRole("button", { name: "Open" });
  opener.focus();
  view.rerender(page(true));
  expect(document.activeElement).toBe(screen.getByLabelText("Thing name"));
  return { opener, close: () => view.rerender(page(false)) };
}

it("leaves focus in another window when the dialog closes by itself", () => {
  const { close } = renderClosingDialog();
  const other = screen.getByLabelText("Other window");
  other.focus();

  close();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(other);
});

it("returns focus to the opener when the dialog closes by itself with focus inside", () => {
  const { opener, close } = renderClosingDialog();

  close();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("stays open while busy", () => {
  renderFramed(true);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  const dialog = screen.getByRole("dialog", { name: "New thing" });

  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(
    screen
      .getByRole("button", { name: "Close New thing" })
      .matches(":disabled"),
  ).toBe(true);
  expect(screen.getByRole("dialog", { name: "New thing" })).toBe(dialog);
});

it("focuses the panel, not a button, when the dialog has no field", () => {
  render(
    createElement(WindowDialog, {
      title: "Delete thing",
      onClose: () => undefined,
      children: createElement("button", null, "Delete thing permanently"),
    }),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("dialog", { name: "Delete thing" }),
  );
});

// A dialog with an opener for a second dialog inside it.
function NestingDialog() {
  const [open, setOpen] = useState(false);
  return createElement(WindowDialog, {
    title: "Outer",
    onClose: () => undefined,
    children: [
      createElement(
        "button",
        { key: "open", onClick: () => setOpen(true) },
        "More",
      ),
      open &&
        createElement(WindowDialog, {
          key: "inner",
          title: "Inner",
          onClose: () => setOpen(false),
          children: createElement("input", { "aria-label": "Inner field" }),
        }),
    ],
  });
}

it("stacks a dialog opened from another in the same layer, holding the outer one inert", () => {
  const view = render(
    createElement(WindowDialogFrame, null, createElement(NestingDialog)),
  );
  const layer = view.container.querySelector(".window-dialog-layer")!;
  const outer = screen.getByRole("dialog", { name: "Outer" });
  const more = screen.getByRole("button", { name: "More" });
  more.focus();
  fireEvent.click(more);

  const inner = screen.getByRole("dialog", { name: "Inner" });
  expect(inner.parentElement).toBe(layer);
  expect(outer.hasAttribute("inert")).toBe(true);

  // Escape closes only the inner dialog and returns focus to its opener.
  fireEvent.keyDown(inner, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Inner" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "Outer" })).toBe(outer);
  expect(outer.hasAttribute("inert")).toBe(false);
  expect(document.activeElement).toBe(more);
});

// An area whose one opener is disabled once its dialog has been used.
function OneUse() {
  const [state, setState] = useState<"new" | "open" | "used">("new");
  return createElement(
    "div",
    { role: "group", tabIndex: -1 },
    createElement(
      "button",
      { disabled: state === "used", onClick: () => setState("open") },
      "Use",
    ),
    state === "open" &&
      createElement(WindowDialog, {
        title: "Use it",
        onClose: () => setState("used"),
        children: null,
      }),
  );
}

it("returns focus to the area around an opener that was disabled meanwhile", () => {
  render(createElement(WindowDialogFrame, null, createElement(OneUse)));
  const opener = screen.getByRole("button", { name: "Use" });
  opener.focus();
  fireEvent.click(opener);

  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(document.activeElement).toBe(screen.getByRole("group"));
});
