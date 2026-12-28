import { describe, expect, it } from "vitest";

import { MAX_DRIVE_CALLS } from "../../drive-calls/drive-call-limit.js";
import { driveRoots } from "./drive-roots.js";

describe("driveRoots", () => {
  it("lists the drives whose roots answer as directories", async () => {
    const present = new Set(["C:\\", "E:\\"]);

    const roots = await driveRoots(async (root) => present.has(root));

    expect(roots).toEqual(["C:\\", "E:\\"]);
  });

  it("leaves out a drive whose probe fails", async () => {
    const roots = await driveRoots(async (root) => {
      if (root === "D:\\") throw new Error("device not ready");
      return root === "C:\\" || root === "D:\\";
    });

    expect(roots).toEqual(["C:\\"]);
  });

  it("leaves out a drive that does not answer in time instead of waiting", async () => {
    let answer = (_isDirectory: boolean) => {};
    const roots = await driveRoots(
      // An offline network drive: its probe never settles.
      (root) =>
        root === "Z:\\"
          ? new Promise((resolve) => (answer = resolve))
          : Promise.resolve(root === "C:\\"),
      50,
    );
    answer(false);

    expect(roots).toEqual(["C:\\"]);
  });

  it("fails when silent drives hold every file call, never asking past the limit", async () => {
    const answers: ((isDirectory: boolean) => void)[] = [];

    await expect(
      driveRoots(() => new Promise((resolve) => answers.push(resolve)), 10),
    ).rejects.toMatchObject({ code: "no_answer" });

    expect(answers).toHaveLength(MAX_DRIVE_CALLS);
    for (const answer of answers) answer(false);
  });
});
