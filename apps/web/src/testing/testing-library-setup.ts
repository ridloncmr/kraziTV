import { configure } from "@testing-library/react";

// The 1s default flakes when the whole workspace tests in parallel: one
// program's first render waits on several fetches. A real hang still fails.
configure({ asyncUtilTimeout: 3_000 });

// jsdom hides a closed popover, as browsers do, but has no way to open one.
// Showing it in place stands in for the browser's top layer, which jsdom does
// not lay out. Tests in the node environment have no elements at all.
if (typeof HTMLElement !== "undefined") {
  HTMLElement.prototype.showPopover = function () {
    this.style.display = "block";
  };
}
