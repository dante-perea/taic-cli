import { describe, it, expect } from "vitest";
import { findReady, findCycles } from "./scheduler.js";

describe("findReady", () => {
  it("excludes issues whose blockers are not Done", () => {
    const issues = [
      { id: "1", identifier: "A", state: "Todo", blockedBy: [] as string[] },
      { id: "2", identifier: "B", state: "Todo", blockedBy: ["1"] },
    ];
    // A still Todo → B not ready
    expect(
      findReady(issues, new Set(), {
        activeStates: ["Todo"],
        doneStates: ["Done"],
      }).map((i) => i.identifier),
    ).toEqual(["A"]);
  });

  it("includes B when A is Done", () => {
    const issues = [
      { id: "1", identifier: "A", state: "Done", blockedBy: [] as string[] },
      { id: "2", identifier: "B", state: "Todo", blockedBy: ["1"] },
    ];
    expect(
      findReady(issues, new Set(), {
        activeStates: ["Todo"],
        doneStates: ["Done"],
      }).map((i) => i.identifier),
    ).toEqual(["B"]);
  });

  it("excludes issues already in activeIssueIds", () => {
    const issues = [
      { id: "1", identifier: "A", state: "Todo", blockedBy: [] as string[] },
      { id: "2", identifier: "B", state: "Todo", blockedBy: [] as string[] },
    ];
    expect(
      findReady(issues, new Set(["1"]), {
        activeStates: ["Todo"],
        doneStates: ["Done"],
      }).map((i) => i.identifier),
    ).toEqual(["B"]);
  });

  it("excludes members of dependency cycles", () => {
    const issues = [
      { id: "1", identifier: "A", state: "Todo", blockedBy: ["2"] },
      { id: "2", identifier: "B", state: "Todo", blockedBy: ["1"] },
      { id: "3", identifier: "C", state: "Todo", blockedBy: [] as string[] },
    ];
    expect(
      findReady(issues, new Set(), {
        activeStates: ["Todo"],
        doneStates: ["Done"],
      }).map((i) => i.identifier),
    ).toEqual(["C"]);
  });
});

describe("findCycles", () => {
  it("detects a simple cycle", () => {
    const issues = [
      { id: "1", identifier: "A", state: "Todo", blockedBy: ["2"] },
      { id: "2", identifier: "B", state: "Todo", blockedBy: ["1"] },
    ];
    expect(findCycles(issues).length).toBeGreaterThan(0);
  });

  it("returns empty when graph is acyclic", () => {
    const issues = [
      { id: "1", identifier: "A", state: "Done", blockedBy: [] as string[] },
      { id: "2", identifier: "B", state: "Todo", blockedBy: ["1"] },
    ];
    expect(findCycles(issues)).toEqual([]);
  });
});
