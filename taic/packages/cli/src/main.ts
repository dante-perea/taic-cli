#!/usr/bin/env node
/**
 * `taic` CLI — thin client over taic-daemon HTTP API + local daemon run.
 */
import { Command } from "commander";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import {
  createApiClient,
  DEFAULT_TAIC_API,
  resolveApiBase,
  TaicApiError,
  type TaicApiClient,
} from "./client.js";
import { runOnboard } from "./onboard.js";
import { runDoctor } from "./doctor.js";

export { DEFAULT_TAIC_API, resolveApiBase } from "./client.js";
export { runOnboard, isOnboardDry } from "./onboard.js";
export { runDoctor } from "./doctor.js";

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
    .description(
      "First-run / repair company home + company.toml (TAIC_ONBOARD_DRY=1 skips network)",
    )
    .requiredOption("--slug <slug>", "company slug under ~/taic/companies/<slug>")
    .option(
      "--project-slug <slug>",
      "Linear project slug (default: taic-<slug> or TAIC_LINEAR_PROJECT_SLUG)",
    )
    .option(
      "--base <path>",
      "companies root (default: ~/taic/companies)",
    )
    .option(
      "--max-concurrent <n>",
      "agent.max_concurrent in company.toml",
      "5",
    )
    .option("--dry", "write local files only; no network (or TAIC_ONBOARD_DRY=1)")
    .action(
      async (opts: {
        slug: string;
        projectSlug?: string;
        base?: string;
        maxConcurrent: string;
        dry?: boolean;
      }) => {
        try {
          const max = Number.parseInt(opts.maxConcurrent, 10);
          if (!Number.isFinite(max) || max < 1) {
            throw new Error(`invalid --max-concurrent: ${opts.maxConcurrent}`);
          }
          const result = await runOnboard({
            slug: opts.slug,
            projectSlug: opts.projectSlug,
            base: opts.base,
            maxConcurrent: max,
            dry: opts.dry === true ? true : undefined,
          });
          printJson({
            ok: true,
            dry: result.dry,
            slug: result.slug,
            companyHome: result.companyHome,
            companyTomlPath: result.companyTomlPath,
            created: result.created,
            skippedExisting: result.skippedExisting,
            next: result.dry
              ? "Run `taic doctor --slug " +
                result.slug +
                "` then start daemon; unset TAIC_ONBOARD_DRY for live probes later"
              : "Run `taic doctor --slug " + result.slug + "`",
          });
        } catch (err) {
          fail(err);
        }
      },
    );

  program
    .command("doctor")
    .description(
      "Structured health: linear env, grok, herdr ping, sqlite path, slots (JSON)",
    )
    .option("--slug <slug>", "company slug (or TAIC_COMPANY_SLUG)")
    .option("--base <path>", "companies root for company.toml resolution")
    .option("--db <path>", "sqlite path override (or TAIC_DB)")
    .option(
      "--daemon",
      "also query running daemon /v1/doctor and merge checks",
    )
    .action(
      async (opts: {
        slug?: string;
        base?: string;
        db?: string;
        daemon?: boolean;
      }) => {
        try {
          applyGlobalApi(program);
          const local = await runDoctor({
            companySlug: opts.slug,
            companyBase: opts.base,
            dbPath: opts.db,
          });

          let daemonBody: unknown = null;
          if (opts.daemon) {
            try {
              daemonBody = await clientFromEnv().doctor();
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              daemonBody = { ok: false, error: msg };
            }
          }

          const data = {
            ok:
              local.ok &&
              (daemonBody === null ||
                (typeof daemonBody === "object" &&
                  daemonBody !== null &&
                  "ok" in daemonBody &&
                  (daemonBody as { ok: unknown }).ok === true)),
            checks: local.checks,
            slots: local.slots,
            ...(daemonBody !== null ? { daemon: daemonBody } : {}),
          };
          printJson(data);
          process.exitCode = data.ok ? 0 : 1;
        } catch (err) {
          fail(err);
        }
      },
    );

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
    .option(
      "--slug <slug>",
      "company slug (loads ~/taic/companies/<slug>/company.toml; or TAIC_COMPANY_SLUG)",
    )
    .option("--host <host>", "bind host", "127.0.0.1")
    .option("--port <port>", "bind port", "7421")
    .option(
      "--db <path>",
      "sqlite path (default: TAIC_DB or ~/.local/state/taic/runs.sqlite)",
    )
    .option(
      "--max-concurrent <n>",
      "concurrency cap (default: company.toml agent.max_concurrent, else 5)",
    )
    .action(
      async (opts: {
        slug?: string;
        host: string;
        port: string;
        db?: string;
        maxConcurrent?: string;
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
  slug?: string;
  host: string;
  port: string;
  db?: string;
  maxConcurrent?: string;
}): Promise<void> {
  // Dynamic import so `taic doctor` etc. do not load better-sqlite3 until needed.
  const { runDaemonForeground: runDaemon } = await import("@taic/daemon");

  const slug = opts.slug?.trim() || process.env.TAIC_COMPANY_SLUG?.trim();
  if (slug) {
    process.env.TAIC_COMPANY_SLUG = slug;
  }

  const dbPath = opts.db?.trim() || defaultDbPath();

  // Only pass maxConcurrent when the operator set the flag; otherwise daemon
  // loads agent.max_concurrent from company.toml (default 5).
  let maxConcurrent: number | undefined;
  if (opts.maxConcurrent !== undefined && opts.maxConcurrent.trim() !== "") {
    const max = Number.parseInt(opts.maxConcurrent, 10);
    if (!Number.isFinite(max) || max < 1) {
      throw new Error(`invalid --max-concurrent: ${opts.maxConcurrent}`);
    }
    maxConcurrent = max;
  }

  const port = Number.parseInt(opts.port, 10);
  if (!Number.isFinite(port) || port < 0 || port > 65535) {
    throw new Error(`invalid --port: ${opts.port}`);
  }

  // Poll loop starts when LINEAR_API_KEY + project slug + paths are configured.
  await runDaemon({
    host: opts.host,
    port,
    dbPath,
    maxConcurrent,
    companySlug: slug,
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
