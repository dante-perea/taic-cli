import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "./db.js";
import { runPollCycle, type PollCycleCtx, type ReapOutcome } from "./loop.js";
import type { LinearClient } from "./linear.js";
import type { IssueNode } from "./scheduler.js";
import type { RunsDb, RunRecord } from "./types.js";
import type { IssueWorktree } from "./worktree.js";
import type { StartGrokAgentResult } from "./herdr.js";
import type { SpawnGrokAgentOpts } from "./spawn.js";

function makeLinear(issues: IssueNode[]): LinearClient & {
  claims: Array<{ issueId: string; stateId: string }>;
  stateSets: Array<{ issueId: string; stateId: string }>;
} {
  const claims: Array<{ issueId: string; stateId: string }> = [];
  const stateSets: Array<{ issueId: string; stateId: string }> = [];
  return {
    claims,
    stateSets,
    fetchProjectIssues: async () => issues.map((i) => ({ ...i, blockedBy: [...i.blockedBy] })),
    setIssueState: async (issueId, stateId) => {
      claims.push({ issueId, stateId });
      stateSets.push({ issueId, stateId });
    },
    resolveStateId: async (stateName) => {
      const map: Record<string, string> = {
        todo: "st-todo",
        "in progress": "st-progress",
        done: "st-done",
        blocked: "st-blocked",
      };
      const id = map[stateName.trim().toLowerCase()];
      if (!id) throw new Error(`unknown state ${stateName}`);
      return id;
    },
  };
}

function baseCtx(
  db: RunsDb,
  linear: LinearClient,
  extras: Partial<PollCycleCtx> = {},
): PollCycleCtx {
  return {
    db,
    linear,
    maxConcurrent: 5,
    session: "taic-test",
    mirrorPath: "/tmp/mirror.git",
    runsDir: "/tmp/runs",
    createWorktree: async ({ identifier }) =>
      ({
        worktreePath: `/tmp/runs/${identifier}`,
        branch: `taic/${identifier}`,
      }) satisfies IssueWorktree,
    spawnAgent: async (opts: SpawnGrokAgentOpts) =>
      ({
        agent: opts.name,
        paneId: opts.paneId,
        dryRun: true,
      }) satisfies StartGrokAgentResult,
    ...extras,
  };
}

describe("runPollCycle", () => {
  let db: RunsDb;

  afterEach(() => {
    db?.close();
  });

  it("with maxConcurrent=1 and two ready issues, starts only one", async () => {
    db = openDb(":memory:");
    const issues: IssueNode[] = [
      { id: "iss-a", identifier: "TAIC-1", state: "Todo", blockedBy: [] },
      { id: "iss-b", identifier: "TAIC-2", state: "Todo", blockedBy: [] },
    ];
    const linear = makeLinear(issues);
    const spawns: string[] = [];
    const worktrees: string[] = [];

    await runPollCycle(
      baseCtx(db, linear, {
        maxConcurrent: 1,
        createWorktree: async ({ identifier }) => {
          worktrees.push(identifier);
          return {
            worktreePath: `/tmp/runs/${identifier}`,
            branch: `taic/${identifier}`,
          };
        },
        spawnAgent: async (opts) => {
          spawns.push(opts.name);
          return { agent: opts.name, paneId: opts.paneId, dryRun: true };
        },
      }),
    );

    expect(spawns).toHaveLength(1);
    expect(worktrees).toHaveLength(1);
    expect(db.countActive()).toBe(1);
    expect(linear.claims).toHaveLength(1);
    expect(linear.claims[0]!.stateId).toBe("st-progress");

    const active = db.listRuns().filter((r) => r.status === "running");
    expect(active).toHaveLength(1);
    expect(["TAIC-1", "TAIC-2"]).toContain(active[0]!.issueIdentifier);
  });

  it("does not start a second issue while a slot is still full", async () => {
    db = openDb(":memory:");
    const issues: IssueNode[] = [
      { id: "iss-a", identifier: "TAIC-1", state: "Todo", blockedBy: [] },
      { id: "iss-b", identifier: "TAIC-2", state: "Todo", blockedBy: [] },
    ];
    const linear = makeLinear(issues);
    const spawns: string[] = [];

    const ctx = baseCtx(db, linear, {
      maxConcurrent: 1,
      spawnAgent: async (opts) => {
        spawns.push(opts.name);
        return { agent: opts.name, paneId: opts.paneId };
      },
    });

    await runPollCycle(ctx);
    expect(spawns).toHaveLength(1);

    await runPollCycle(ctx);
    // Still only one: active run holds the sole slot; second ready stays Todo.
    expect(spawns).toHaveLength(1);
    expect(db.countActive()).toBe(1);
  });

  it("fills up to maxConcurrent when multiple ready", async () => {
    db = openDb(":memory:");
    const issues: IssueNode[] = [
      { id: "iss-a", identifier: "TAIC-1", state: "Todo", blockedBy: [] },
      { id: "iss-b", identifier: "TAIC-2", state: "Todo", blockedBy: [] },
      { id: "iss-c", identifier: "TAIC-3", state: "Todo", blockedBy: [] },
    ];
    const linear = makeLinear(issues);
    const spawns: string[] = [];

    await runPollCycle(
      baseCtx(db, linear, {
        maxConcurrent: 2,
        spawnAgent: async (opts) => {
          spawns.push(opts.name);
          return { agent: opts.name, paneId: opts.paneId };
        },
      }),
    );

    expect(spawns).toHaveLength(2);
    expect(db.countActive()).toBe(2);
    expect(linear.claims).toHaveLength(2);
  });

  it("skips issues already represented by an active local run", async () => {
    db = openDb(":memory:");
    db.insertRun({
      id: "run-existing",
      issueId: "iss-a",
      issueIdentifier: "TAIC-1",
      status: "running",
      startedAt: new Date().toISOString(),
    });
    const issues: IssueNode[] = [
      { id: "iss-a", identifier: "TAIC-1", state: "Todo", blockedBy: [] },
      { id: "iss-b", identifier: "TAIC-2", state: "Todo", blockedBy: [] },
    ];
    const linear = makeLinear(issues);
    const spawns: string[] = [];

    await runPollCycle(
      baseCtx(db, linear, {
        maxConcurrent: 5,
        spawnAgent: async (opts) => {
          spawns.push(opts.name);
          return { agent: opts.name, paneId: opts.paneId };
        },
      }),
    );

    expect(spawns).toHaveLength(1);
    // herdr agent names are lowercased (taic-2 from TAIC-2)
    expect(spawns[0]).toMatch(/taic-2/i);
    expect(linear.claims.map((c) => c.issueId)).toEqual(["iss-b"]);
  });

  it("reaps completed runs: Linear Done + free slot", async () => {
    db = openDb(":memory:");
    db.insertRun({
      id: "run-1",
      issueId: "iss-a",
      issueIdentifier: "TAIC-1",
      status: "running",
      agentName: "TAIC-1",
      paneId: "pane-TAIC-1",
      herdrSession: "taic-test",
      startedAt: new Date().toISOString(),
    });
    const linear = makeLinear([
      { id: "iss-a", identifier: "TAIC-1", state: "In Progress", blockedBy: [] },
      { id: "iss-b", identifier: "TAIC-2", state: "Todo", blockedBy: [] },
    ]);
    const outcomes = new Map<string, ReapOutcome>([["run-1", "completed"]]);
    const spawns: string[] = [];

    await runPollCycle(
      baseCtx(db, linear, {
        maxConcurrent: 1,
        inspectRun: async (run: RunRecord) => outcomes.get(run.id) ?? null,
        spawnAgent: async (opts) => {
          spawns.push(opts.name);
          return { agent: opts.name, paneId: opts.paneId };
        },
      }),
    );

    const finished = db.getRun("run-1");
    expect(finished?.status).toBe("completed");
    expect(finished?.endedAt).toBeTruthy();
    // Reap set Done, then free slot claimed TAIC-2.
    expect(linear.stateSets.some((s) => s.issueId === "iss-a" && s.stateId === "st-done")).toBe(
      true,
    );
    expect(spawns).toHaveLength(1);
    expect(db.countActive()).toBe(1);
  });

  it("records lastPoll meta on success", async () => {
    db = openDb(":memory:");
    const linear = makeLinear([]);
    const fixed = new Date("2026-07-30T12:00:00.000Z");

    await runPollCycle(
      baseCtx(db, linear, {
        now: () => fixed,
        herdr: {
          ping: async () => true,
          ensureSession: async () => {},
          startGrokAgent: async () => ({ agent: "x", paneId: "p" }),
          waitUntil: async () => {},
        },
      }),
    );

    const meta = db.getMeta();
    expect(meta.lastPollAt).toBe(fixed.toISOString());
    expect(meta.lastPollOk).toBe(true);
    expect(meta.herdrOk).toBe(true);
  });

  it("on Linear fetch failure sets lastPollOk false and does not claim", async () => {
    db = openDb(":memory:");
    const linear: LinearClient = {
      fetchProjectIssues: async () => {
        throw new Error("Linear GraphQL HTTP 500");
      },
      setIssueState: vi.fn(async () => {}),
      resolveStateId: vi.fn(async () => "st"),
    };

    await runPollCycle(baseCtx(db, linear, { maxConcurrent: 1 }));

    expect(db.getMeta().lastPollOk).toBe(false);
    expect(linear.setIssueState).not.toHaveBeenCalled();
    expect(db.countActive()).toBe(0);
  });

  it("marks run failed and does not leave slot held when worktree fails after claim", async () => {
    db = openDb(":memory:");
    const issues: IssueNode[] = [
      { id: "iss-a", identifier: "TAIC-1", state: "Todo", blockedBy: [] },
    ];
    const linear = makeLinear(issues);

    await runPollCycle(
      baseCtx(db, linear, {
        maxConcurrent: 1,
        createWorktree: async () => {
          throw new Error("git worktree add failed");
        },
      }),
    );

    expect(linear.claims).toHaveLength(1);
    const runs = db.listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe("failed");
    expect(runs[0]!.errorSummary).toMatch(/worktree/i);
    expect(db.countActive()).toBe(0);
  });
});
