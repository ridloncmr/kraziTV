import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listRenderNodes } from "./render-nodes.js";

describe("listRenderNodes", () => {
  let folder: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "krazitv-dri-"));
  });

  afterEach(() => rm(folder, { recursive: true }));

  it("lists only render nodes, by number rather than name", async () => {
    for (const name of ["renderD1000", "card1", "renderD129", "renderD128"]) {
      await writeFile(join(folder, name), "");
    }

    await expect(listRenderNodes(folder)).resolves.toEqual([
      `${folder}/renderD128`,
      `${folder}/renderD129`,
      `${folder}/renderD1000`,
    ]);
  });

  it("finds none on a platform without the device folder", async () => {
    await expect(listRenderNodes(join(folder, "absent"))).resolves.toEqual([]);
  });
});
