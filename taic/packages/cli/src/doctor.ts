/**
 * Local `taic doctor` probes: linear env, grok binary, herdr ping, sqlite path, slots.
 * Does not require a running daemon (optional daemon merge can come later).
 */
import { accessSync, constants, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import {
  DEFAULT_MAX_CONCURRENT,
  companyHome,
  parseCompanyToml,
  type CompanyConfig,
} from "@taic/shared";

const execFileAsync = promisify(execFile);

export type DoctorCheck = {
  name: string;
  ok: boolean;
  detail?: string;
};

export type DoctorResult = {
  ok: boolean;
  checks: DoctorCheck[];
  slots?: { max: number; detail: string };
};

export type DoctorDeps = {
  which?: (bin: string) => Promise<string | null>;
  herdrPing?: () => Promise<boolean>;
  /** Probe sqlite path (parent writable / file openable). */
  sqliteProbe?: (path: string) => Promise<{ ok: boolean; detail: string }>;
};

export type DoctorOpts = {
  env?: NodeJS.ProcessEnv;
  companySlug?: string;
  /** Companies root for resolving company home. */
  companyBase?: string;
  companyTomlPath?: string;
  dbPath?: string;
  deps?: DoctorDeps;
};

async function defaultWhich(bin: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("which", [bin], {
      env: process.env,
      timeout: 5_000,
    });
    const p = stdout.trim();
    return p.length > 0 ? p : null;
  } catch {
    return null;
  }
}

async function defaultHerdrPing(): Promise<boolean> {
  try {
    await execFileAsync("herdr", ["ping"], {
      env: process.env,
      timeout: 10_000,
    });
    return true;
  } catch {
    // Some herdr builds use `herdr status` / exit non-zero when idle; treat
    // binary present + any successful exec of `herdr --help` as soft ok is
    // avoided — strict ping only.
    return false;
  }
}

function defaultSqliteProbe(path: string): { ok: boolean; detail: string } {
  try {
    const dir = dirname(path);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    accessSync(dir, constants.W_OK);
    if (existsSync(path)) {
      accessSync(path, constants.R_OK | constants.W_OK);
      return { ok: true, detail: `writable ${path}` };
    }
    return { ok: true, detail: `parent writable ${dir}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, detail: msg };
  }
}

function resolveCompanyConfig(opts: DoctorOpts, env: NodeJS.ProcessEnv): {
  cfg: CompanyConfig | null;
  tomlPath: string | undefined;
  home: string | undefined;
} {
  const slug =
    opts.companySlug?.trim() ||
    env.TAIC_COMPANY_SLUG?.trim() ||
    undefined;
  const base =
    opts.companyBase ??
    (env.HOME
      ? join(env.HOME, "taic", "companies")
      : join(homedir(), "taic", "companies"));
  const home = slug ? companyHome(slug, base) : undefined;
  const tomlPath =
    opts.companyTomlPath ??
    env.TAIC_COMPANY_TOML ??
    (home ? join(home, "company.toml") : undefined);

  if (tomlPath && existsSync(tomlPath)) {
    try {
      const cfg = parseCompanyToml(readFileSync(tomlPath, "utf8"));
      return { cfg, tomlPath, home: home ?? companyHome(cfg.slug, base) };
    } catch {
      return { cfg: null, tomlPath, home };
    }
  }
  return { cfg: null, tomlPath, home };
}

function resolveDbPath(
  opts: DoctorOpts,
  env: NodeJS.ProcessEnv,
  home: string | undefined,
): string {
  if (opts.dbPath?.trim()) return opts.dbPath.trim();
  if (env.TAIC_DB?.trim()) return env.TAIC_DB.trim();
  if (home) return join(home, "state", "daemon.sqlite");
  return join(homedir(), ".local/state/taic/runs.sqlite");
}

/**
 * Run structured local health checks (JSON-friendly for agents).
 */
export async function runDoctor(opts: DoctorOpts = {}): Promise<DoctorResult> {
  const env = opts.env ?? process.env;
  const deps = opts.deps ?? {};
  const which = deps.which ?? defaultWhich;
  const herdrPing = deps.herdrPing ?? defaultHerdrPing;
  const sqliteProbe =
    deps.sqliteProbe ??
    (async (p: string) => defaultSqliteProbe(p));

  const { cfg, home } = resolveCompanyConfig(opts, env);
  const checks: DoctorCheck[] = [];

  // 1. Linear env (host-only PAT; presence only — never log the value)
  const linearKey = env.LINEAR_API_KEY?.trim();
  if (linearKey && linearKey.length > 0) {
    checks.push({
      name: "linear_env",
      ok: true,
      detail: "LINEAR_API_KEY set",
    });
  } else {
    checks.push({
      name: "linear_env",
      ok: false,
      detail: "LINEAR_API_KEY missing (host-only; do not inject into agents)",
    });
  }

  // 2. grok binary
  const grokPath = await which("grok");
  if (grokPath) {
    checks.push({ name: "grok", ok: true, detail: grokPath });
  } else {
    checks.push({ name: "grok", ok: false, detail: "grok not found on PATH" });
  }

  // 3. herdr ping
  const herdrPath = await which("herdr");
  if (!herdrPath) {
    checks.push({ name: "herdr", ok: false, detail: "herdr not found on PATH" });
  } else {
    const pingOk = await herdrPing();
    checks.push({
      name: "herdr",
      ok: pingOk,
      detail: pingOk ? `ping ok (${herdrPath})` : `ping failed (${herdrPath})`,
    });
  }

  // 4. sqlite path
  const dbPath = resolveDbPath(opts, env, home);
  const sqlite = await sqliteProbe(dbPath);
  checks.push({
    name: "sqlite",
    ok: sqlite.ok,
    detail: sqlite.detail,
  });

  // 5. slots (from company.toml max_concurrent, default 5)
  const max = cfg?.agent.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const slotsOk = Number.isFinite(max) && max >= 1 && max <= 32;
  checks.push({
    name: "slots",
    ok: slotsOk,
    detail: cfg
      ? `max_concurrent=${max} (company.toml slug=${cfg.slug})`
      : `max_concurrent=${max} (default; no company.toml)`,
  });

  return {
    ok: checks.every((c) => c.ok),
    checks,
    slots: { max, detail: `0/${max} (local probe; active count needs daemon)` },
  };
}
