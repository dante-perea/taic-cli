import { describe, it, expect, afterEach } from "vitest";
import { openDb } from "./db.js";
import type { RunsDb } from "./types.js";
import type { RunStatus } from "./types.js";

const baseRun = {
  worktreePath: null as string | null,
  branch: null as string | null,
  herdrSession: null as string | null,
  paneId: null as string | null,
  agentName: null as string | null,
  startedAt: null as string | null,
  endedAt: null as string | null,
  lastEventAt: null as string | null,
  turnCount: 0,
  errorSummary: null as string | null,
  linearStateAtClaim: null as string | null,
  issueTitle: null as string | null,
  issueUrl: null as string | null,
};

describe("RunsDb", () => {
  let db: RunsDb;

  afterEach(() => {
    db?.close();
  });

  it("counts only non-terminal runs as active", () => {
    db = openDb(":memory:");
    db.insertRun({
      id: "1",
      issueId: "a",
      issueIdentifier: "TAIC-1",
      status: "running",
      ...baseRun,
    });
    db.insertRun({
      id: "2",
      issueId: "b",
      issueIdentifier: "TAIC-2",
      status: "completed",
      ...baseRun,
    });
    expect(db.countActive()).toBe(1);
  });

  it("counts all active statuses and ignores terminal ones", () => {
    db = openDb(":memory:");
    const active: RunStatus[] = ["queued", "starting", "running", "blocked"];
    const terminal: RunStatus[] = ["completed", "failed", "cancelled"];
    let n = 0;
    for (const status of active) {
      n += 1;
      db.insertRun({
        id: `active-${status}`,
        issueId: `issue-${status}`,
        issueIdentifier: `TAIC-A-${status}`,
        status,
        ...baseRun,
      });
    }
    for (const status of terminal) {
      db.insertRun({
        id: `term-${status}`,
        issueId: `issue-${status}`,
        issueIdentifier: `TAIC-T-${status}`,
        status,
        ...baseRun,
      });
    }
    expect(db.countActive()).toBe(active.length);
    expect(db.listRuns().length).toBe(active.length + terminal.length);
  });

  it("getRun and listRuns return inserted rows", () => {
    db = openDb(":memory:");
    const inserted = db.insertRun({
      id: "run-1",
      issueId: "iss-1",
      issueIdentifier: "TAIC-10",
      status: "queued",
      ...baseRun,
      issueTitle: "Do the thing",
      issueUrl: "https://linear.app/x/issue/TAIC-10",
    });
    expect(inserted.id).toBe("run-1");
    expect(inserted.issueIdentifier).toBe("TAIC-10");
    expect(inserted.status).toBe("queued");
    expect(inserted.issueTitle).toBe("Do the thing");

    const got = db.getRun("run-1");
    expect(got).toEqual(inserted);
    expect(db.getRun("missing")).toBeUndefined();

    const listed = db.listRuns();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe("run-1");

    expect(db.listRuns({ status: "queued" })).toHaveLength(1);
    expect(db.listRuns({ status: "running" })).toHaveLength(0);
  });

  it("updateStatus changes status and optional fields", () => {
    db = openDb(":memory:");
    db.insertRun({
      id: "run-2",
      issueId: "iss-2",
      issueIdentifier: "TAIC-20",
      status: "starting",
      ...baseRun,
    });
    const updated = db.updateStatus("run-2", "failed", {
      endedAt: "2026-07-30T12:00:00.000Z",
      errorSummary: "boom",
    });
    expect(updated?.status).toBe("failed");
    expect(updated?.endedAt).toBe("2026-07-30T12:00:00.000Z");
    expect(updated?.errorSummary).toBe("boom");
    expect(db.countActive()).toBe(0);
    expect(db.updateStatus("nope", "running")).toBeUndefined();
  });

  it("daemon_meta defaults and setMeta", () => {
    db = openDb(":memory:");
    const meta = db.getMeta();
    expect(meta.schemaVersion).toBe(1);
    expect(meta.lastPollAt).toBeNull();
    expect(meta.lastPollOk).toBeNull();
    expect(meta.herdrOk).toBeNull();

    const next = db.setMeta({
      lastPollAt: "2026-07-30T00:00:00.000Z",
      lastPollOk: true,
      herdrOk: true,
    });
    expect(next.lastPollAt).toBe("2026-07-30T00:00:00.000Z");
    expect(next.lastPollOk).toBe(true);
    expect(next.herdrOk).toBe(true);
    expect(next.schemaVersion).toBe(1);
    expect(db.getMeta()).toEqual(next);
  });
});
