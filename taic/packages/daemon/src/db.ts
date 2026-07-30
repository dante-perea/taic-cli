/**
 * SQLite runs store for taic-daemon.
 * Schema: design §5.5 — `runs` + `daemon_meta`.
 */
import Database from "better-sqlite3";
import type {
  DaemonMeta,
  InsertRunInput,
  RunRecord,
  RunStatus,
  RunsDb,
} from "./types.js";
import { ACTIVE_STATUSES } from "./types.js";

const SCHEMA_VERSION = 1;

const CREATE_RUNS = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY NOT NULL,
  issue_id TEXT NOT NULL,
  issue_identifier TEXT NOT NULL,
  status TEXT NOT NULL,
  worktree_path TEXT,
  branch TEXT,
  herdr_session TEXT,
  pane_id TEXT,
  agent_name TEXT,
  started_at TEXT,
  ended_at TEXT,
  last_event_at TEXT,
  turn_count INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  linear_state_at_claim TEXT,
  issue_title TEXT,
  issue_url TEXT
);
`;

const CREATE_DAEMON_META = `
CREATE TABLE IF NOT EXISTS daemon_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT
);
`;

type RunRow = {
  id: string;
  issue_id: string;
  issue_identifier: string;
  status: string;
  worktree_path: string | null;
  branch: string | null;
  herdr_session: string | null;
  pane_id: string | null;
  agent_name: string | null;
  started_at: string | null;
  ended_at: string | null;
  last_event_at: string | null;
  turn_count: number;
  error_summary: string | null;
  linear_state_at_claim: string | null;
  issue_title: string | null;
  issue_url: string | null;
};

function rowToRecord(row: RunRow): RunRecord {
  return {
    id: row.id,
    issueId: row.issue_id,
    issueIdentifier: row.issue_identifier,
    status: row.status as RunStatus,
    worktreePath: row.worktree_path,
    branch: row.branch,
    herdrSession: row.herdr_session,
    paneId: row.pane_id,
    agentName: row.agent_name,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    lastEventAt: row.last_event_at,
    turnCount: row.turn_count,
    errorSummary: row.error_summary,
    linearStateAtClaim: row.linear_state_at_claim,
    issueTitle: row.issue_title,
    issueUrl: row.issue_url,
  };
}

function normalizeInsert(run: InsertRunInput): RunRecord {
  return {
    id: run.id,
    issueId: run.issueId,
    issueIdentifier: run.issueIdentifier,
    status: run.status,
    worktreePath: run.worktreePath ?? null,
    branch: run.branch ?? null,
    herdrSession: run.herdrSession ?? null,
    paneId: run.paneId ?? null,
    agentName: run.agentName ?? null,
    startedAt: run.startedAt ?? null,
    endedAt: run.endedAt ?? null,
    lastEventAt: run.lastEventAt ?? null,
    turnCount: run.turnCount ?? 0,
    errorSummary: run.errorSummary ?? null,
    linearStateAtClaim: run.linearStateAtClaim ?? null,
    issueTitle: run.issueTitle ?? null,
    issueUrl: run.issueUrl ?? null,
  };
}

function boolToStore(v: boolean | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return v ? "1" : "0";
}

function storeToBool(v: string | null | undefined): boolean | null {
  if (v === null || v === undefined) return null;
  if (v === "1") return true;
  if (v === "0") return false;
  return null;
}

/**
 * Open (or create) the runs database at `path`.
 * Use `":memory:"` for tests.
 */
export function openDb(path: string): RunsDb {
  const sqlite = new Database(path);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec(CREATE_RUNS);
  sqlite.exec(CREATE_DAEMON_META);

  const getMetaStmt = sqlite.prepare(
    "SELECT value FROM daemon_meta WHERE key = ?",
  );
  const upsertMetaStmt = sqlite.prepare(
    `INSERT INTO daemon_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );

  const existingVersion = getMetaStmt.get("schema_version") as
    | { value: string }
    | undefined;
  if (!existingVersion) {
    upsertMetaStmt.run("schema_version", String(SCHEMA_VERSION));
  }

  const insertStmt = sqlite.prepare(`
    INSERT INTO runs (
      id, issue_id, issue_identifier, status,
      worktree_path, branch, herdr_session, pane_id, agent_name,
      started_at, ended_at, last_event_at, turn_count,
      error_summary, linear_state_at_claim, issue_title, issue_url
    ) VALUES (
      @id, @issueId, @issueIdentifier, @status,
      @worktreePath, @branch, @herdrSession, @paneId, @agentName,
      @startedAt, @endedAt, @lastEventAt, @turnCount,
      @errorSummary, @linearStateAtClaim, @issueTitle, @issueUrl
    )
  `);

  const getByIdStmt = sqlite.prepare("SELECT * FROM runs WHERE id = ?");
  const listAllStmt = sqlite.prepare(
    "SELECT * FROM runs ORDER BY COALESCE(started_at, id) DESC",
  );
  const listByStatusStmt = sqlite.prepare(
    "SELECT * FROM runs WHERE status = ? ORDER BY COALESCE(started_at, id) DESC",
  );

  const activePlaceholders = ACTIVE_STATUSES.map(() => "?").join(", ");
  const countActiveStmt = sqlite.prepare(
    `SELECT COUNT(*) AS n FROM runs WHERE status IN (${activePlaceholders})`,
  );

  const updateStatusStmt = sqlite.prepare(`
    UPDATE runs SET
      status = @status,
      ended_at = COALESCE(@endedAt, ended_at),
      last_event_at = COALESCE(@lastEventAt, last_event_at),
      error_summary = COALESCE(@errorSummary, error_summary),
      started_at = COALESCE(@startedAt, started_at)
    WHERE id = @id
  `);

  function getMeta(): DaemonMeta {
    const schemaRaw = getMetaStmt.get("schema_version") as
      | { value: string }
      | undefined;
    const lastPollAt = getMetaStmt.get("last_poll_at") as
      | { value: string }
      | undefined;
    const lastPollOk = getMetaStmt.get("last_poll_ok") as
      | { value: string }
      | undefined;
    const herdrOk = getMetaStmt.get("herdr_ok") as
      | { value: string }
      | undefined;
    return {
      schemaVersion: schemaRaw ? Number(schemaRaw.value) : SCHEMA_VERSION,
      lastPollAt: lastPollAt?.value ?? null,
      lastPollOk: storeToBool(lastPollOk?.value),
      herdrOk: storeToBool(herdrOk?.value),
    };
  }

  function setMeta(patch: Partial<DaemonMeta>): DaemonMeta {
    if (patch.schemaVersion !== undefined) {
      upsertMetaStmt.run("schema_version", String(patch.schemaVersion));
    }
    if (patch.lastPollAt !== undefined) {
      upsertMetaStmt.run("last_poll_at", patch.lastPollAt);
    }
    if (patch.lastPollOk !== undefined) {
      upsertMetaStmt.run("last_poll_ok", boolToStore(patch.lastPollOk));
    }
    if (patch.herdrOk !== undefined) {
      upsertMetaStmt.run("herdr_ok", boolToStore(patch.herdrOk));
    }
    return getMeta();
  }

  const api: RunsDb = {
    insertRun(run: InsertRunInput): RunRecord {
      const rec = normalizeInsert(run);
      insertStmt.run(rec);
      return rec;
    },

    listRuns(filter?: { status?: RunStatus }): RunRecord[] {
      const rows = (
        filter?.status
          ? (listByStatusStmt.all(filter.status) as RunRow[])
          : (listAllStmt.all() as RunRow[])
      );
      return rows.map(rowToRecord);
    },

    getRun(id: string): RunRecord | undefined {
      const row = getByIdStmt.get(id) as RunRow | undefined;
      return row ? rowToRecord(row) : undefined;
    },

    updateStatus(
      id: string,
      status: RunStatus,
      extras?: Partial<
        Pick<RunRecord, "endedAt" | "lastEventAt" | "errorSummary" | "startedAt">
      >,
    ): RunRecord | undefined {
      const info = updateStatusStmt.run({
        id,
        status,
        endedAt: extras?.endedAt ?? null,
        lastEventAt: extras?.lastEventAt ?? null,
        errorSummary: extras?.errorSummary ?? null,
        startedAt: extras?.startedAt ?? null,
      });
      if (info.changes === 0) return undefined;
      return api.getRun(id);
    },

    countActive(): number {
      const row = countActiveStmt.get(...ACTIVE_STATUSES) as { n: number };
      return row.n;
    },

    getMeta,
    setMeta,

    close(): void {
      sqlite.close();
    },
  };

  return api;
}
