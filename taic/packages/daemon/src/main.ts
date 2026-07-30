/**
 * taic-daemon process entry: HTTP API + poll loop (N=5, default 5000ms).
 */
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MAX_CONCURRENT,
  companyHome,
  parseCompanyToml,
} from "@taic/shared";
import { openDb } from "./db.js";
import {
  createHerdrClient,
  mapHerdrStatusToReap,
} from "./herdr.js";
import { createLinearClient } from "./linear.js";
import {
  DEFAULT_POLL_INTERVAL_MS,
  startPollLoop,
  type PollCycleCtx,
  type ReapOutcome,
} from "./loop.js";
import { startDaemonServer } from "./server.js";
import type { RunRecord, RunsDb } from "./types.js";

export type DaemonMainOpts = {
  host?: string;
  port?: number;
  dbPath?: string;
  maxConcurrent?: number;
  pollIntervalMs?: number;
  /** Company slug for paths / session (env TAIC_COMPANY_SLUG). */
  companySlug?: string;
  /** company.toml path; if set, load project slug + max concurrent. */
  companyTomlPath?: string;
  linearApiKey?: string;
  linearProjectSlug?: string;
  mirrorPath?: string;
  runsDir?: string;
  session?: string;
  /** When false, do not start poll loop even if Linear is configured. */
  enablePoll?: boolean;
  log?: (msg: string) => void;
};

export type DaemonMainHandle = {
  baseUrl: string;
  db: RunsDb;
  stop: () => Promise<void>;
};

function defaultDbPath(): string {
  if (process.env.TAIC_DB && process.env.TAIC_DB.trim().length > 0) {
    return process.env.TAIC_DB.trim();
  }
  return join(homedir(), ".local/state/taic/runs.sqlite");
}

function resolveOpts(opts: DaemonMainOpts): Required<
  Pick<
    DaemonMainOpts,
    | "host"
    | "port"
    | "dbPath"
    | "maxConcurrent"
    | "pollIntervalMs"
    | "enablePoll"
  >
> &
  DaemonMainOpts {
  let maxConcurrent = opts.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  let linearProjectSlug =
    opts.linearProjectSlug ?? process.env.TAIC_LINEAR_PROJECT_SLUG;
  let companySlug = opts.companySlug ?? process.env.TAIC_COMPANY_SLUG;

  const tomlPath =
    opts.companyTomlPath ??
    process.env.TAIC_COMPANY_TOML ??
    (companySlug
      ? join(companyHome(companySlug), "company.toml")
      : undefined);

  if (tomlPath && existsSync(tomlPath)) {
    try {
      const cfg = parseCompanyToml(readFileSync(tomlPath, "utf8"));
      companySlug = companySlug ?? cfg.slug;
      linearProjectSlug = linearProjectSlug ?? cfg.linear.projectSlug;
      if (opts.maxConcurrent === undefined) {
        maxConcurrent = cfg.agent.maxConcurrent;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`taic-daemon: failed to parse ${tomlPath}: ${msg}`);
    }
  }

  const home = companySlug ? companyHome(companySlug) : undefined;
  const mirrorPath =
    opts.mirrorPath ??
    process.env.TAIC_MIRROR_PATH ??
    (home ? join(home, "repos", "mirror.git") : undefined);
  const runsDir =
    opts.runsDir ??
    process.env.TAIC_RUNS_DIR ??
    (home ? join(home, "runs") : undefined);
  const session =
    opts.session ??
    process.env.TAIC_HERDR_SESSION ??
    (companySlug ? `taic-${companySlug}` : "taic");

  return {
    ...opts,
    host: opts.host ?? "127.0.0.1",
    port: opts.port ?? 7421,
    dbPath: opts.dbPath ?? defaultDbPath(),
    maxConcurrent,
    pollIntervalMs: opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    enablePoll: opts.enablePoll !== false,
    companySlug,
    linearProjectSlug,
    mirrorPath,
    runsDir,
    session,
    linearApiKey: opts.linearApiKey ?? process.env.LINEAR_API_KEY,
  };
}

/**
 * Start HTTP API and (when Linear + paths configured) the poll loop.
 * Resolves once listening; call `stop()` to shut down.
 */
export async function runDaemonMain(
  opts: DaemonMainOpts = {},
): Promise<DaemonMainHandle> {
  const resolved = resolveOpts(opts);
  const log = opts.log ?? ((msg: string) => console.error(msg));

  const dbPath = resolved.dbPath;
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = openDb(dbPath);
  const { server, baseUrl } = await startDaemonServer(
    { db, maxConcurrent: resolved.maxConcurrent },
    { host: resolved.host, port: resolved.port },
  );

  log(`taic-daemon listening on ${baseUrl}`);
  log(`sqlite: ${dbPath}`);
  log(`max concurrent: ${resolved.maxConcurrent}`);

  let pollStop: (() => void) | undefined;

  const apiKey = resolved.linearApiKey?.trim();
  const projectSlug = resolved.linearProjectSlug?.trim();
  const mirrorPath = resolved.mirrorPath;
  const runsDir = resolved.runsDir;
  const canPoll =
    resolved.enablePoll &&
    Boolean(apiKey) &&
    Boolean(projectSlug) &&
    Boolean(mirrorPath) &&
    Boolean(runsDir);

  if (canPoll) {
    const herdr = createHerdrClient();
    const linear = createLinearClient({
      apiKey: apiKey!,
      projectSlug: projectSlug!,
    });
    const inspectRun = async (run: RunRecord): Promise<ReapOutcome> => {
      const target = run.agentName || run.paneId;
      if (!target) {
        return "failed";
      }
      const snap = await herdr.getAgentStatus(target);
      return mapHerdrStatusToReap(snap.status);
    };
    const ctx: PollCycleCtx = {
      db,
      linear,
      herdr,
      maxConcurrent: resolved.maxConcurrent,
      session: resolved.session!,
      mirrorPath: mirrorPath!,
      runsDir: runsDir!,
      inspectRun,
      log: (msg, meta) => {
        if (meta) log(`poll: ${msg} ${JSON.stringify(meta)}`);
        else log(`poll: ${msg}`);
      },
    };
    const handle = startPollLoop(ctx, resolved.pollIntervalMs);
    pollStop = () => handle.stop();
    log(
      `poll loop enabled (interval=${resolved.pollIntervalMs}ms, project=${projectSlug})`,
    );
  } else {
    log(
      "poll loop disabled (need LINEAR_API_KEY, project slug, mirrorPath, runsDir)",
    );
  }

  const stop = async (): Promise<void> => {
    pollStop?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      setTimeout(() => resolve(), 2000).unref();
    });
    try {
      db.close();
    } catch {
      /* ignore */
    }
  };

  return { baseUrl, db, stop };
}

/**
 * Foreground daemon: listen + poll until SIGINT/SIGTERM.
 */
export async function runDaemonForeground(
  opts: DaemonMainOpts = {},
): Promise<void> {
  const handle = await runDaemonMain(opts);
  console.error("press Ctrl+C to stop");

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      console.error("taic-daemon shutting down…");
      void handle.stop().finally(() => resolve());
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const thisFile = fileURLToPath(import.meta.url);
    const entryNorm = entry.replace(/\\/g, "/");
    const thisNorm = thisFile.replace(/\\/g, "/");
    if (entryNorm === thisNorm) return true;
    if (
      entryNorm.endsWith("/packages/daemon/src/main.ts") ||
      entryNorm.endsWith("/packages/daemon/dist/main.js")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runDaemonForeground().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
