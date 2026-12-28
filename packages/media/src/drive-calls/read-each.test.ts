import { describe, expect, it } from "vitest";

import { readEach } from "./read-each.js";

const ITEMS = Array.from({ length: 20 }, (_, index) => index);

describe("readEach", () => {
  it.each([
    { oneCallAtATime: false, most: 3 },
    { oneCallAtATime: true, most: 1 },
  ])(
    "keeps the items' order with $most under way",
    async ({ oneCallAtATime, most }) => {
      let active = 0;
      let maxActive = 0;

      const answers = await readEach(
        ITEMS,
        async (item) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          // Earlier items take longer, so they settle out of order.
          for (let turn = item; turn < 20; turn += 1) await Promise.resolve();
          active -= 1;
          return item * 2;
        },
        { oneCallAtATime },
      );

      expect(answers).toEqual(ITEMS.map((item) => item * 2));
      expect(maxActive).toBe(most);
    },
  );

  it("starts nothing more once one read has failed", async () => {
    const started: number[] = [];

    await expect(
      readEach(
        ITEMS,
        async (item) => {
          started.push(item);
          await Promise.resolve();
          if (item === 0) throw new Error("EIO");
        },
        { oneCallAtATime: false },
      ),
    ).rejects.toThrow("EIO");
    await new Promise((resolve) => setImmediate(resolve));

    expect(started).toEqual([0, 1, 2]);
  });
});
