#!/usr/bin/env node
/**
 * `taic` CLI — thin client over taic-daemon HTTP API + local daemon run.
 */
import { Command } from "commander";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import {
  createApiClient,
  DEFAULT_TAIC_API,
  resolveApiBase,
  TaicApiError,
  type TaicApiClient,
} from "./client.js";

export { DEFAULT_TAIC_API, resolveApiBase } from "./client.js";

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function fail(err: unknown): never {
  if (err instanceof TaicApiError) {
    console.error(`taic: ${err.message}`);
    process.exit(err.status === 0 ? 1 : err.status >= 400 && err.status < 600 ? 1 : 1);
  }
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`taic: ${msg}`);
  process.exit(1);
}

function clientFromEnv(): TaicApiClient {
  return createApiClient({ baseUrl: resolveApiBase() });
}

/**
 * Build the commander program (no side effects). Used by tests and runCli.
 */
export function createProgram(): Command {
  const program = new Command();

  program
    .name("taic")
    .description(
      "TAIC control plane CLI — daemon client + onboard/doctor (company operators and agents).",
    )
    .version("0.1.0")
    .option(
      "--api <url>",
      "daemon base URL (overrides TAIC_API)",
      process.env.TAIC_API ?? DEFAULT_TAIC_API,
    );

  program
    .command("onboard")
    .description("First-run / repair company connections (Linear, grok, herdr, daemon)")
    .action(() => {
      console.error(
        "taic onboard: not implemented yet (see Task 10). Use `taic doctor` against a running daemon.",
      );
      process.exitCode = 1;
    });

  program
    .command("doctor")
    .description("Structured health checks from the daemon (JSON)")
    .action(async () => {
      try {
        applyGlobalApi(program);
        const data = await clientFromEnv().doctor();
        printJson(data);
        const ok =
          typeof data === "object" &&
          data !== null &&
          "ok" in data &&
          (data as { ok: unknown }).ok === true;
        process.exitCode = ok ? 0 : 1;
      } catch (err) {
        fail(err);
      }
    });

  program
    .command("status")
    .description("Slots, last poll, herdr summary from the daemon (JSON)")
    .action(async () => {
      try {
        applyGlobalApi(program);
        const data = await clientFromEnv().status();
        printJson(data);
      } catch (err) {
        fail(err);
      }
    });

  const runs = program
    .command("runs")
    .description("Inspect and control agent runs");

  runs
    .command("list")
    .description("List runs (optional status filter)")
    .option(
      "--status <status>",
      "filter: queued|starting|running|blocked|completed|failed|cancelled",
    )
    .action(async (opts: { status?: string }) => {
      try {
        applyGlobalApi(program);
        const data = await clientFromEnv().listRuns(opts.status);
        printJson(data);
      } catch (err) {
        fail(err);
      }
    });

  runs
    .command("show")
    .description("Show one run by id")
    .argument("<id>", "run id")
    .action(async (id: string) => {
      try {
        applyGlobalApi(program);
        const data = await clientFromEnv().getRun(id);
        printJson(data);
      } catch (err) {
        fail(err);
      }
    });

  runs
    .command("cancel")
    .description("Cancel a non-terminal run")
    .argument("<id>", "run id")
    .action(async (id: string) => {
      try {
        applyGlobalApi(program);
        const data = await clientFromEnv().cancelRun(id);
        printJson(data);
      } catch (err) {
        fail(err);
      }
    });

  const daemon = program
    .command("daemon")
    .description("Daemon lifecycle");

  daemon
    .command("run")
    .description("Start taic-daemon HTTP API in-process (foreground)")
    .option("--host <host>", "bind host", "127.0.0.1")
    .option("--port <port>", "bind port", "7421")
    .option(
      "--db <path>",
      "sqlite path (default: TAIC_DB or ~/.local/state/taic/runs.sqlite)",
    )
    .option(
      "--max-concurrent <n>",
      "concurrency cap",
      String(5),
    )
    .action(
      async (opts: {
        host: string;
        port: string;
        db?: string;
        maxConcurrent: string;
      }) => {
        try {
          await runDaemonForeground(opts);
        } catch (err) {
          fail(err);
        }
      },
    );

  return program;
}

/** Apply global `--api` to process.env.TAIC_API for client resolution. */
function applyGlobalApi(program: Command): void {
  const opts = program.opts<{ api?: string }>();
  if (opts.api && opts.api.trim().length > 0) {
    process.env.TAIC_API = opts.api.trim();
  }
}

function defaultDbPath(): string {
  if (process.env.TAIC_DB && process.env.TAIC_DB.trim().length > 0) {
    return process.env.TAIC_DB.trim();
  }
  return `${homedir()}/.local/state/taic/runs.sqlite`;
}

async function runDaemonForeground(opts: {
  host: string;
  port: string;
  db?: string;
  maxConcurrent: string;
}): Promise<void> {
  // Dynamic import so `taic doctor` etc. do not load better-sqlite3 until needed.
  const { openDb, startDaemonServer } = await import("@taic/daemon");

  const dbPath = opts.db?.trim() || defaultDbPath();
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const max = Number.parseInt(opts.maxConcurrent, 10);
  if (!Number.isFinite(max) || max < 1) {
    throw new Error(`invalid --max-concurrent: ${opts.maxConcurrent}`);
  }

  const port = Number.parseInt(opts.port, 10);
  if (!Number.isFinite(port) || port < 0 || port > 65535) {
    throw new Error(`invalid --port: ${opts.port}`);
  }

  const db = openDb(dbPath);
  const { server, baseUrl } = await startDaemonServer(
    { db, maxConcurrent: max },
    { host: opts.host, port },
  );

  console.error(`taic-daemon listening on ${baseUrl}`);
  console.error(`sqlite: ${dbPath}`);
  console.error(`max concurrent: ${max}`);
  console.error("press Ctrl+C to stop");

  const shutdown = () => {
    console.error("taic-daemon shutting down…");
    server.close(() => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      process.exit(0);
    });
    // Force exit if close hangs.
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  // Keep process alive until signal.
  await new Promise<void>(() => {
    /* never resolves; signal handlers exit */
  });
}

/**
 * Parse argv and run. Returns after command completes (except `daemon run`).
 */
export async function runCli(argv: string[] = process.argv): Promise<void> {
  const program = createProgram();
  // commander throws on unknown; exitOverride helps tests if needed later.
  await program.parseAsync(argv);
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const thisFile = fileURLToPath(import.meta.url);
    // Compare resolved paths (tsx may pass .ts; node may pass .js).
    const entryNorm = entry.replace(/\\/g, "/");
    const thisNorm = thisFile.replace(/\\/g, "/");
    if (entryNorm === thisNorm) return true;
    // Built entry: dist/taic.js may re-export or be renamed from main.js
    if (
      entryNorm.endsWith("/packages/cli/dist/taic.js") ||
      entryNorm.endsWith("/packages/cli/dist/main.js") ||
      entryNorm.endsWith("/packages/cli/src/main.ts")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runCli(process.argv).catch((err) => {
    fail(err);
  });
}
