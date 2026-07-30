/**
 * Poll loop orchestration for taic-daemon.
 * Every cycle: reap finished runs → Linear poll → DAG ready-set → claim/spawn
 * until maxConcurrent slots filled (default N=5).
 */
import { randomUUID } from "node:crypto";
import { DEFAULT_MAX_CONCURRENT } from "@taic/shared";
import type { LinearClient } from "./linear.js";
import type { HerdrClient, StartGrokAgentResult } from "./herdr.js";
import { findReady, type IssueNode } from "./scheduler.js";
import {
  createIssueWorktree,
  type CreateIssueWorktreeOpts,
  type IssueWorktree,
} from "./worktree.js";
import { spawnGrokAgent, type SpawnGrokAgentOpts } from "./spawn.js";
import {
  isActiveStatus,
  type RunRecord,
  type RunsDb,
} from "./types.js";

/** Default poll interval (ms). */
export const DEFAULT_POLL_INTERVAL_MS = 5000;

/**
 * Sanitize Linear identifier (e.g. TAIC-8) into a valid herdr agent name.
 * herdr requires: starts with [a-z], then [a-z0-9_-], max 32 chars.
 */
export function herdrAgentName(identifier: string): string {
  const raw = identifier
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+/g, "-");
  let name = raw.length > 0 ? raw : "issue";
  if (!/^[a-z]/.test(name)) {
    name = `a${name}`;
  }
  return name.slice(0, 32);
}

export const DEFAULT_ACTIVE_STATES = ["Todo"] as const;
export const DEFAULT_DONE_STATES = ["Done"] as const;
export const DEFAULT_CLAIM_STATE = "In Progress";
export const DEFAULT_COMPLETED_STATE = "Done";
export const DEFAULT_BLOCKED_STATE = "Blocked";

/** Terminal outcome from inspectRun; null means still active. */
export type ReapOutcome = "completed" | "failed" | "blocked" | null;

export type PollCycleCtx = {
  db: RunsDb;
  linear: LinearClient;
  /** Concurrency cap (default DEFAULT_MAX_CONCURRENT = 5). */
  maxConcurrent?: number;
  /** herdr session name (e.g. taic-<slug>). */
  session: string;
  mirrorPath: string;
  runsDir: string;
  /** Optional herdr client (ping + default spawn path). */
  herdr?: HerdrClient;
  activeStates?: string[];
  doneStates?: string[];
  claimStateName?: string;
  completedStateName?: string;
  blockedStateName?: string;
  /** Injectable worktree creator (tests). */
  createWorktree?: (
    opts: CreateIssueWorktreeOpts,
  ) => Promise<IssueWorktree>;
  /** Injectable spawn (tests). */
  spawnAgent?: (opts: SpawnGrokAgentOpts) => Promise<StartGrokAgentResult>;
  /**
   * Inspect an active run; return terminal status or null if still running.
   * When omitted, reaping is a no-op (runs stay active until cancelled).
   */
  inspectRun?: (run: RunRecord) => Promise<ReapOutcome>;
  buildPrompt?: (issue: IssueNode) => string;
  now?: () => Date;
  newRunId?: () => string;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
};

function defaultPrompt(issue: IssueNode): string {
  const title = issue.title?.trim() || "(no title)";
  const body = (issue.description ?? "").trim() || "(no description)";
  return [
    `You are working on Linear issue ${issue.identifier}.`,
    `Title: ${title}`,
    ``,
    `Description:`,
    body,
    ``,
    `Do the work only in this worktree (current directory).`,
    `Do not request or load LINEAR_API_KEY / Infisical secrets.`,
    `When acceptance criteria are met, stop; do not expand scope.`,
  ].join("\n");
}

function activeIssueIds(db: RunsDb): Set<string> {
  const ids = new Set<string>();
  for (const run of db.listRuns()) {
    if (isActiveStatus(run.status)) {
      ids.add(run.issueId);
    }
  }
  return ids;
}

async function reapFinished(ctx: PollCycleCtx): Promise<void> {
  if (!ctx.inspectRun) return;

  const completedStateName = ctx.completedStateName ?? DEFAULT_COMPLETED_STATE;
  const blockedStateName = ctx.blockedStateName ?? DEFAULT_BLOCKED_STATE;
  const now = ctx.now ?? (() => new Date());
  const log = ctx.log ?? (() => {});

  const active = ctx.db.listRuns().filter((r) => isActiveStatus(r.status));
  for (const run of active) {
    let outcome: ReapOutcome;
    try {
      outcome = await ctx.inspectRun(run);
    } catch (err) {
      log("inspectRun failed", {
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    if (!outcome) continue;

    const ts = now().toISOString();

    if (outcome === "completed") {
      try {
        const stateId = await ctx.linear.resolveStateId(completedStateName);
        await ctx.linear.setIssueState(run.issueId, stateId);
      } catch (err) {
        log("Linear Done transition failed", {
          runId: run.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      ctx.db.updateStatus(run.id, "completed", {
        endedAt: ts,
        lastEventAt: ts,
      });
      continue;
    }

    if (outcome === "blocked") {
      try {
        const stateId = await ctx.linear.resolveStateId(blockedStateName);
        await ctx.linear.setIssueState(run.issueId, stateId);
      } catch (err) {
        log("Linear Blocked transition failed", {
          runId: run.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      // Blocked still holds a slot (active status) until human unblocks/cancel.
      ctx.db.updateStatus(run.id, "blocked", { lastEventAt: ts });
      continue;
    }

    // failed
    ctx.db.updateStatus(run.id, "failed", {
      endedAt: ts,
      lastEventAt: ts,
      errorSummary: "agent failed (reap)",
    });
  }
}

/**
 * One poll cycle: reap → Linear fetch → ready-set → claim/spawn until slots full.
 */
export async function runPollCycle(ctx: PollCycleCtx): Promise<void> {
  const db = ctx.db;
  const max = ctx.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const now = ctx.now ?? (() => new Date());
  const log = ctx.log ?? (() => {});
  const activeStates = ctx.activeStates ?? [...DEFAULT_ACTIVE_STATES];
  const doneStates = ctx.doneStates ?? [...DEFAULT_DONE_STATES];
  const claimStateName = ctx.claimStateName ?? DEFAULT_CLAIM_STATE;
  const createWorktree = ctx.createWorktree ?? createIssueWorktree;
  const newRunId = ctx.newRunId ?? (() => randomUUID());

  const spawnAgent =
    ctx.spawnAgent ??
    (async (opts: SpawnGrokAgentOpts) => {
      if (!ctx.herdr) {
        throw new Error("spawnAgent requires herdr client or inject spawnAgent");
      }
      return spawnGrokAgent({ ...opts, client: ctx.herdr });
    });

  // herdr health (best-effort)
  if (ctx.herdr) {
    try {
      const ok = await ctx.herdr.ping();
      db.setMeta({ herdrOk: ok });
    } catch {
      db.setMeta({ herdrOk: false });
    }
  }

  try {
    await reapFinished(ctx);

    const issues = await ctx.linear.fetchProjectIssues();
    const ready = findReady(issues, activeIssueIds(db), {
      activeStates,
      doneStates,
    });

    for (const issue of ready) {
      if (db.countActive() >= max) break;

      const runId = newRunId();
      const paneId = `pane-${issue.identifier}`;
      // herdr: name must start with lowercase letter; [a-z0-9_-]{1,32}
      const agentName = herdrAgentName(issue.identifier);
      const startedAt = now().toISOString();

      let claimed = false;
      try {
        const claimStateId = await ctx.linear.resolveStateId(claimStateName);
        await ctx.linear.setIssueState(issue.id, claimStateId);
        claimed = true;

        const wt = await createWorktree({
          mirrorPath: ctx.mirrorPath,
          runsDir: ctx.runsDir,
          identifier: issue.identifier,
        });

        const prompt = (ctx.buildPrompt ?? defaultPrompt)(issue);

        // Reserve slot before spawn so concurrent cycles see it.
        db.insertRun({
          id: runId,
          issueId: issue.id,
          issueIdentifier: issue.identifier,
          status: "starting",
          worktreePath: wt.worktreePath,
          branch: wt.branch,
          herdrSession: ctx.session,
          paneId,
          agentName,
          startedAt,
          lastEventAt: startedAt,
          linearStateAtClaim: claimStateName,
        });

        // spawnAgent inject may ignore client; still pass when herdr present.
        await spawnAgent({
          client: (ctx.herdr ?? ({} as HerdrClient)),
          session: ctx.session,
          paneId,
          name: agentName,
          cwd: wt.worktreePath,
          prompt,
        });

        db.updateStatus(runId, "running", {
          startedAt,
          lastEventAt: now().toISOString(),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log("claim/spawn failed", {
          issueId: issue.id,
          identifier: issue.identifier,
          error: message,
          claimed,
        });

        const existing = db.getRun(runId);
        const endedAt = now().toISOString();
        if (existing) {
          db.updateStatus(runId, "failed", {
            endedAt,
            lastEventAt: endedAt,
            errorSummary: message,
          });
        } else if (claimed) {
          // Worktree/spawn failed after claim but before insert.
          db.insertRun({
            id: runId,
            issueId: issue.id,
            issueIdentifier: issue.identifier,
            status: "failed",
            herdrSession: ctx.session,
            paneId,
            agentName,
            startedAt,
            endedAt,
            lastEventAt: endedAt,
            errorSummary: message,
            linearStateAtClaim: claimStateName,
          });
        }
        // Continue to next ready issue; free slot (failed is terminal).
      }
    }

    db.setMeta({
      lastPollAt: now().toISOString(),
      lastPollOk: true,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log("poll cycle failed", { error: message });
    db.setMeta({
      lastPollAt: now().toISOString(),
      lastPollOk: false,
    });
  }
}

export type PollLoopHandle = {
  stop: () => void;
  /** True while the interval is scheduled. */
  readonly running: boolean;
};

/**
 * Schedule `runPollCycle` every `intervalMs` (default 5000).
 * Runs one cycle immediately unless `opts.immediate === false`.
 */
export function startPollLoop(
  ctx: PollCycleCtx,
  intervalMs: number = DEFAULT_POLL_INTERVAL_MS,
  opts: { immediate?: boolean } = {},
): PollLoopHandle {
  let stopped = false;
  let inFlight: Promise<void> | null = null;

  const tick = () => {
    if (stopped) return;
    if (inFlight) return; // skip overlapping cycles
    inFlight = runPollCycle(ctx)
      .catch((err) => {
        const log = ctx.log ?? (() => {});
        log("poll loop tick error", {
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        inFlight = null;
      });
  };

  if (opts.immediate !== false) {
    tick();
  }

  const timer = setInterval(tick, intervalMs);
  // Allow process to exit if nothing else keeps it alive (tests).
  if (typeof timer.unref === "function") {
    timer.unref();
  }

  return {
    get running() {
      return !stopped;
    },
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
