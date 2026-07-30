/**
 * HTTP API route handlers for taic-daemon (`/v1/*`).
 * Shared by CLI and taic-dashboard.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { DEFAULT_MAX_CONCURRENT } from "@taic/shared";
import type { RunStatus, RunsDb } from "./types.js";
import { isTerminalStatus } from "./types.js";

export type DaemonApiDeps = {
  db: RunsDb;
  /** Concurrency cap (default DEFAULT_MAX_CONCURRENT = 5). */
  maxConcurrent?: number;
};

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

function sendJson(
  res: ServerResponse,
  status: number,
  body: JsonValue,
): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(payload));
  res.end(payload);
}

function readUrl(req: IncomingMessage): URL {
  // Host is only used for pathname/search parsing.
  const host = req.headers.host ?? "127.0.0.1";
  return new URL(req.url ?? "/", `http://${host}`);
}

const VALID_STATUSES = new Set<string>([
  "queued",
  "starting",
  "running",
  "blocked",
  "completed",
  "failed",
  "cancelled",
]);

function slotsBody(db: RunsDb, max: number) {
  return {
    used: db.countActive(),
    max,
  };
}

/**
 * Handle a single HTTP request for the daemon API.
 * Returns true if a route matched and responded; false if not found.
 */
export function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: DaemonApiDeps,
): boolean {
  const db = deps.db;
  const max = deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const method = (req.method ?? "GET").toUpperCase();
  const url = readUrl(req);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (method === "GET" && path === "/v1/health") {
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === "GET" && path === "/v1/status") {
    const meta = db.getMeta();
    sendJson(res, 200, {
      slots: slotsBody(db, max),
      lastPoll: meta.lastPollAt,
      herdrOk: meta.herdrOk,
    });
    return true;
  }

  if (method === "GET" && path === "/v1/runs") {
    const statusParam = url.searchParams.get("status");
    if (statusParam !== null && statusParam !== "") {
      if (!VALID_STATUSES.has(statusParam)) {
        sendJson(res, 400, {
          error: `invalid status filter: ${statusParam}`,
        });
        return true;
      }
      sendJson(res, 200, {
        runs: db.listRuns({ status: statusParam as RunStatus }),
      });
      return true;
    }
    sendJson(res, 200, { runs: db.listRuns() });
    return true;
  }

  const runMatch = path.match(/^\/v1\/runs\/([^/]+)$/);
  if (method === "GET" && runMatch) {
    const id = decodeURIComponent(runMatch[1]!);
    const run = db.getRun(id);
    if (!run) {
      sendJson(res, 404, { error: `run not found: ${id}` });
      return true;
    }
    sendJson(res, 200, run as unknown as JsonValue);
    return true;
  }

  const cancelMatch = path.match(/^\/v1\/runs\/([^/]+)\/cancel$/);
  if (method === "POST" && cancelMatch) {
    const id = decodeURIComponent(cancelMatch[1]!);
    const existing = db.getRun(id);
    if (!existing) {
      sendJson(res, 404, { error: `run not found: ${id}` });
      return true;
    }
    if (existing.status === "cancelled") {
      sendJson(res, 200, { run: existing as unknown as JsonValue });
      return true;
    }
    if (isTerminalStatus(existing.status)) {
      sendJson(res, 409, {
        error: `run is already terminal (${existing.status}); cannot cancel`,
      });
      return true;
    }
    const now = new Date().toISOString();
    const updated = db.updateStatus(id, "cancelled", {
      endedAt: now,
      lastEventAt: now,
    });
    sendJson(res, 200, { run: updated as unknown as JsonValue });
    return true;
  }

  if (method === "GET" && path === "/v1/doctor") {
    const meta = db.getMeta();
    const slots = slotsBody(db, max);

    const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];

    // SQLite: reachable if we can read meta + count.
    try {
      void db.getMeta();
      void db.countActive();
      checks.push({ name: "sqlite", ok: true, detail: "open" });
    } catch (err) {
      checks.push({
        name: "sqlite",
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    if (meta.herdrOk === true) {
      checks.push({ name: "herdr", ok: true, detail: "ok" });
    } else if (meta.herdrOk === false) {
      checks.push({ name: "herdr", ok: false, detail: "not ok" });
    } else {
      checks.push({ name: "herdr", ok: false, detail: "unknown" });
    }

    if (meta.lastPollAt) {
      const pollOk = meta.lastPollOk !== false;
      checks.push({
        name: "lastPoll",
        ok: pollOk,
        detail: meta.lastPollAt,
      });
    } else {
      checks.push({ name: "lastPoll", ok: false, detail: "never" });
    }

    const slotsOk = slots.used <= slots.max;
    checks.push({
      name: "slots",
      ok: slotsOk,
      detail: `${slots.used}/${slots.max}`,
    });

    const ok = checks.every((c) => c.ok);
    sendJson(res, 200, {
      ok,
      checks: checks as unknown as JsonValue,
      slots,
      lastPoll: meta.lastPollAt,
      lastPollOk: meta.lastPollOk,
      herdrOk: meta.herdrOk,
    });
    return true;
  }

  return false;
}

/**
 * Top-level request dispatcher: API routes or 404 JSON.
 */
export function createApiHandler(deps: DaemonApiDeps) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    try {
      const handled = handleApiRequest(req, res, deps);
      if (!handled) {
        sendJson(res, 404, { error: "not found" });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: message });
      } else {
        res.destroy(err instanceof Error ? err : undefined);
      }
    }
  };
}
