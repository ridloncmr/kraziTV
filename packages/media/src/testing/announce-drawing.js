// Preloaded into the real SVG renderer with Node's `--import`, so a test can
// wait until it is drawing instead of guessing how long it takes to start.
// Drawing then holds the main thread, so the word is written synchronously.
import { writeSync } from "node:fs";

import { Resvg } from "@resvg/resvg-wasm";

const { render } = Resvg.prototype;

/** Says on stderr that drawing starts, then draws as usual. */
Resvg.prototype.render = function () {
  writeSync(2, "drawing");
  return render.call(this);
};
