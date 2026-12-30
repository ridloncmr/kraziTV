import { describe, expect, it } from "vitest";

import {
  parseDependencies,
  planWaves,
  renderRunOrderBlock,
} from "./run-order.mjs";

const OPEN = { complete: false, label: "Open" };
const DONE = { complete: true, label: "Complete on 2026-12-23" };

/** A ticket as the sync script hands it over. */
function ticket(id, dependsOn, status = OPEN) {
  return { id, title: `Do ${id}`, file: "0001-a.md", dependsOn, status };
}

describe("parseDependencies", () => {
  it("reads inline, wrapped, listed, and empty dependencies", () => {
    const plan = `# Plan

### T-001: First

**Blocking dependencies**: None. ADR 0020 is in place.

**Implementation notes**: See T-009.

### T-002: Second

**Blocking dependencies**: T-001, and
U-003 for migration order.

### T-003: Third

**Blocking dependencies**

- T-001.
- T-002.

**Verification**: T-008 stays green.

### T-004: Fourth

**Goal**: Says nothing about T-001.
`;
    expect([...parseDependencies(plan)]).toEqual([
      ["T-001", []],
      ["T-002", ["T-001", "U-003"]],
      ["T-003", ["T-001", "T-002"]],
      ["T-004", undefined],
    ]);
  });

  it("lists a ticket once, however often the field names it", () => {
    const plan = `### T-004: Fourth

**Blocking dependencies**: T-001, T-002 and T-003. T-002 adds the menu that
T-003 and this ticket fill.
`;
    expect(parseDependencies(plan).get("T-004")).toEqual([
      "T-001",
      "T-002",
      "T-003",
    ]);
  });
});

describe("planWaves", () => {
  it("puts each ticket one wave after the last one it waits for", () => {
    const waves = planWaves([
      ticket("T-003", ["T-001", "T-002"]),
      ticket("T-001", []),
      ticket("T-002", ["T-001"]),
      ticket("U-001", []),
    ]);
    expect(waves.map((wave) => wave.map(({ id }) => id))).toEqual([
      ["T-001", "U-001"],
      ["T-002"],
      ["T-003"],
    ]);
  });

  it("rejects a ticket that does not say what blocks it", () => {
    expect(() => planWaves([ticket("T-001", undefined)])).toThrow(
      /T-001 has no/,
    );
  });

  it("rejects a dependency no plan has", () => {
    expect(() => planWaves([ticket("T-001", ["T-404"])])).toThrow(
      /T-001 waits for T-404/,
    );
  });

  it("names the tickets in a cycle", () => {
    expect(() =>
      planWaves([
        ticket("T-001", []),
        ticket("T-002", ["T-003"]),
        ticket("T-003", ["T-002"]),
      ]),
    ).toThrow(/T-002, T-003/);
  });
});

describe("renderRunOrderBlock", () => {
  it("lists as ready only open tickets whose dependencies are complete", () => {
    const block = renderRunOrderBlock([
      ticket("T-001", [], DONE),
      ticket("T-002", ["T-001"]),
      ticket("T-003", ["T-002"]),
      ticket("T-004", ["T-001"], { complete: false, label: "In progress" }),
    ]);
    expect(block).toContain("Progress: 1 of 4 tickets complete.");
    expect(block).toContain("Ready to start: T-002.");
    expect(block).toContain(
      "| 3 | [T-003](0001-a.md) | Do T-003 | T-002 | Open |",
    );
  });

  it("says when nothing is ready", () => {
    expect(renderRunOrderBlock([ticket("T-001", [], DONE)])).toContain(
      "Ready to start: none.",
    );
  });
});
