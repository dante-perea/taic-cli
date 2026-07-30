/** Run lifecycle statuses persisted in SQLite. */
export type RunStatus =
  | "queued"
  | "starting"
  | "running"
  | "blocked"
  | "completed"
  | "failed"
  | "cancelled";

/** Non-terminal statuses that consume a concurrency slot. */
export const ACTIVE_STATUSES: readonly RunStatus[] = [
  "queued",
  "starting",
  "running",
  "blocked",
] as const;

/** Terminal statuses that free a concurrency slot. */
export const TERMINAL_STATUSES: readonly RunStatus[] = [
  "completed",
  "failed",
  "cancelled",
] as const;

export function isTerminalStatus(status: RunStatus): boolean {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

export function isActiveStatus(status: RunStatus): boolean {
  return (ACTIVE_STATUSES as readonly string[]).includes(status);
}

/** Row shape for the `runs` table (API / domain form). */
export interface RunRecord {
  id: string;
  issueId: string;
  issueIdentifier: string;
  status: RunStatus;
  worktreePath: string | null;
  branch: string | null;
  herdrSession: string | null;
  paneId: string | null;
  agentName: string | null;
  startedAt: string | null;
  endedAt: string | null;
  lastEventAt: string | null;
  turnCount: number;
  errorSummary: string | null;
  linearStateAtClaim: string | null;
  issueTitle: string | null;
  issueUrl: string | null;
}

/** Fields required to insert a new run; optional columns default to null/0. */
export type InsertRunInput = {
  id: string;
  issueId: string;
  issueIdentifier: string;
  status: RunStatus;
  worktreePath?: string | null;
  branch?: string | null;
  herdrSession?: string | null;
  paneId?: string | null;
  agentName?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  lastEventAt?: string | null;
  turnCount?: number;
  errorSummary?: string | null;
  linearStateAtClaim?: string | null;
  issueTitle?: string | null;
  issueUrl?: string | null;
};

/** Key/value meta for daemon health and schema version. */
export interface DaemonMeta {
  lastPollAt: string | null;
  lastPollOk: boolean | null;
  herdrOk: boolean | null;
  schemaVersion: number;
}

export interface RunsDb {
  insertRun(run: InsertRunInput): RunRecord;
  listRuns(filter?: { status?: RunStatus }): RunRecord[];
  getRun(id: string): RunRecord | undefined;
  updateStatus(
    id: string,
    status: RunStatus,
    extras?: Partial<
      Pick<RunRecord, "endedAt" | "lastEventAt" | "errorSummary" | "startedAt">
    >,
  ): RunRecord | undefined;
  countActive(): number;
  getMeta(): DaemonMeta;
  setMeta(patch: Partial<DaemonMeta>): DaemonMeta;
  close(): void;
}
