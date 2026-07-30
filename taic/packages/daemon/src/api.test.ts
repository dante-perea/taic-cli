import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { openDb } from "./db.js";
import type { RunsDb } from "./types.js";
import { createDaemonServer, type DaemonApiDeps } from "./server.js";
import { DEFAULT_MAX_CONCURRENT } from "@taic/shared";

async function listen(server: Server): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("expected TCP address");
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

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

describe("daemon HTTP API /v1/*", () => {
  let db: RunsDb;
  let server: Server;
  let baseUrl: string;
  let close: () => Promise<void>;

  beforeEach(async () => {
    db = openDb(":memory:");
    const deps: DaemonApiDeps = { db, maxConcurrent: DEFAULT_MAX_CONCURRENT };
    server = createDaemonServer(deps);
    const listened = await listen(server);
    baseUrl = listened.baseUrl;
    close = listened.close;
  });

  afterEach(async () => {
    await close?.();
    db?.close();
  });

  it("GET /v1/health returns ok", async () => {
    const res = await fetch(`${baseUrl}/v1/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("GET /v1/status reports slots, lastPoll, herdrOk", async () => {
    db.insertRun({
      id: "r1",
      issueId: "i1",
      issueIdentifier: "TAIC-1",
      status: "running",
      ...baseRun,
    });
    db.setMeta({
      lastPollAt: "2026-07-30T12:00:00.000Z",
      lastPollOk: true,
      herdrOk: true,
    });

    const res = await fetch(`${baseUrl}/v1/status`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      slots: { used: 1, max: DEFAULT_MAX_CONCURRENT },
      lastPoll: "2026-07-30T12:00:00.000Z",
      herdrOk: true,
    });
  });

  it("GET /v1/runs lists runs and supports status filter", async () => {
    db.insertRun({
      id: "r1",
      issueId: "i1",
      issueIdentifier: "TAIC-1",
      status: "running",
      ...baseRun,
    });
    db.insertRun({
      id: "r2",
      issueId: "i2",
      issueIdentifier: "TAIC-2",
      status: "completed",
      ...baseRun,
    });

    const all = await fetch(`${baseUrl}/v1/runs`);
    expect(all.status).toBe(200);
    const allBody = (await all.json()) as { runs: { id: string }[] };
    expect(allBody.runs).toHaveLength(2);
    expect(allBody.runs.map((r) => r.id).sort()).toEqual(["r1", "r2"]);

    const filtered = await fetch(`${baseUrl}/v1/runs?status=running`);
    expect(filtered.status).toBe(200);
    const filteredBody = (await filtered.json()) as { runs: { id: string; status: string }[] };
    expect(filteredBody.runs).toHaveLength(1);
    expect(filteredBody.runs[0]?.id).toBe("r1");
    expect(filteredBody.runs[0]?.status).toBe("running");
  });

  it("GET /v1/runs/:id returns run or 404", async () => {
    db.insertRun({
      id: "run-42",
      issueId: "iss-42",
      issueIdentifier: "TAIC-42",
      status: "queued",
      ...baseRun,
      issueTitle: "Ship API",
    });

    const ok = await fetch(`${baseUrl}/v1/runs/run-42`);
    expect(ok.status).toBe(200);
    const run = (await ok.json()) as { id: string; issueTitle: string | null };
    expect(run.id).toBe("run-42");
    expect(run.issueTitle).toBe("Ship API");

    const missing = await fetch(`${baseUrl}/v1/runs/nope`);
    expect(missing.status).toBe(404);
    const err = (await missing.json()) as { error: string };
    expect(err.error).toMatch(/not found/i);
  });

  it("POST /v1/runs/:id/cancel cancels active run", async () => {
    db.insertRun({
      id: "run-c",
      issueId: "iss-c",
      issueIdentifier: "TAIC-9",
      status: "running",
      ...baseRun,
      startedAt: "2026-07-30T10:00:00.000Z",
    });

    const res = await fetch(`${baseUrl}/v1/runs/run-c/cancel`, { method: "POST" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      run: { id: string; status: string; endedAt: string | null };
    };
    expect(body.run.id).toBe("run-c");
    expect(body.run.status).toBe("cancelled");
    expect(body.run.endedAt).toBeTruthy();
    expect(db.getRun("run-c")?.status).toBe("cancelled");
    expect(db.countActive()).toBe(0);
  });

  it("POST /v1/runs/:id/cancel returns 404 when missing", async () => {
    const res = await fetch(`${baseUrl}/v1/runs/missing/cancel`, { method: "POST" });
    expect(res.status).toBe(404);
  });

  it("POST /v1/runs/:id/cancel rejects terminal non-cancelled runs", async () => {
    db.insertRun({
      id: "run-done",
      issueId: "iss-d",
      issueIdentifier: "TAIC-8",
      status: "completed",
      ...baseRun,
    });
    const res = await fetch(`${baseUrl}/v1/runs/run-done/cancel`, { method: "POST" });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/terminal|completed|cancel/i);
  });

  it("GET /v1/doctor returns structured checks", async () => {
    db.setMeta({
      lastPollAt: "2026-07-30T11:00:00.000Z",
      lastPollOk: true,
      herdrOk: false,
    });
    db.insertRun({
      id: "r1",
      issueId: "i1",
      issueIdentifier: "TAIC-1",
      status: "running",
      ...baseRun,
    });

    const res = await fetch(`${baseUrl}/v1/doctor`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      checks: Array<{ name: string; ok: boolean; detail?: string }>;
      slots: { used: number; max: number };
    };
    expect(body.slots).toEqual({ used: 1, max: DEFAULT_MAX_CONCURRENT });
    expect(Array.isArray(body.checks)).toBe(true);
    const names = body.checks.map((c) => c.name);
    expect(names).toContain("sqlite");
    expect(names).toContain("herdr");
    expect(names).toContain("lastPoll");
    const herdr = body.checks.find((c) => c.name === "herdr");
    expect(herdr?.ok).toBe(false);
    expect(body.ok).toBe(false);
  });

  it("unknown route returns 404", async () => {
    const res = await fetch(`${baseUrl}/v1/nope`);
    expect(res.status).toBe(404);
  });
});
