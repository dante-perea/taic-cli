/**
 * herdr CLI client for taic-daemon (session / pane / grok agent).
 * Child env is always stripped of tracker PATs and vault secrets.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Env names that must never appear in herdr/grok child processes. */
export const FORBIDDEN_ENV_NAMES = [
  "LINEAR_API_KEY",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "JIRA_API_TOKEN",
  "JIRA_EMAIL",
  "JIRA_BASE_URL",
  "ASANA_PAT",
  "GITLAB_PAT",
  "GITLAB_TOKEN",
  "INFISICAL_TOKEN",
  "INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET",
  "INFISICAL_CLIENT_SECRET",
  "INFISICAL_CLIENT_ID",
  "VERCEL_TOKEN",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_TOKEN",
] as const;

const FORBIDDEN_SET = new Set<string>(FORBIDDEN_ENV_NAMES);

/**
 * Drop tracker/vault keys from an env map (explicit denylist).
 * Does not mutate the input.
 */
export function stripChildEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (FORBIDDEN_SET.has(key)) continue;
    out[key] = value;
  }
  return out;
}

export function isHerdrDryRun(
  env: NodeJS.ProcessEnv = process.env,
  override?: boolean,
): boolean {
  if (override !== undefined) return override;
  // Host control flag: honor process.env even when a custom child env is passed.
  const v = env.TAIC_HERDR_DRY_RUN ?? process.env.TAIC_HERDR_DRY_RUN;
  return v === "1" || v === "true" || v === "yes";
}

export type StartGrokAgentOpts = {
  paneId: string;
  name: string;
  cwd: string;
  prompt: string;
  /** Optional start readiness timeout (ms) passed to herdr. */
  timeoutMs?: number;
};

export type StartGrokAgentResult = {
  agent: string;
  paneId: string;
  dryRun?: boolean;
};

export type WaitUntilOpts = {
  agent: string;
  states: string[];
  timeoutMs?: number;
};

export type HerdrClient = {
  ping(): Promise<boolean>;
  ensureSession(name: string): Promise<void>;
  startGrokAgent(opts: StartGrokAgentOpts): Promise<StartGrokAgentResult>;
  waitUntil(opts: WaitUntilOpts): Promise<void>;
};

export type HerdrClientOpts = {
  /** Binary name or absolute path (default: `herdr` on PATH). */
  binary?: string;
  /** Base env for child processes; stripped of forbidden keys. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Force dry-run (otherwise reads TAIC_HERDR_DRY_RUN). */
  dryRun?: boolean;
};

type ExecResult = { stdout: string; stderr: string };

export function createHerdrClient(opts: HerdrClientOpts = {}): HerdrClient {
  const binary = opts.binary ?? "herdr";
  const baseEnv = opts.env ?? process.env;

  function childEnv(): NodeJS.ProcessEnv {
    return stripChildEnv(baseEnv);
  }

  function dryRun(): boolean {
    return isHerdrDryRun(baseEnv, opts.dryRun);
  }

  async function run(
    args: string[],
    runOpts?: { cwd?: string },
  ): Promise<ExecResult> {
    return execFileAsync(binary, args, {
      env: childEnv(),
      cwd: runOpts?.cwd,
      maxBuffer: 10 * 1024 * 1024,
    });
  }

  return {
    async ping(): Promise<boolean> {
      try {
        const { stdout } = await run(["status", "--json"]);
        const parsed = JSON.parse(stdout) as {
          server?: { running?: boolean };
        };
        return Boolean(parsed.server?.running);
      } catch {
        return false;
      }
    },

    async ensureSession(name: string): Promise<void> {
      if (!name) {
        throw new Error("herdr session name is required");
      }
      if (dryRun()) return;
      // `--session <name>` selects/creates the named session config.
      await run(["--session", name, "status", "--json"]);
    },

    async startGrokAgent(
      startOpts: StartGrokAgentOpts,
    ): Promise<StartGrokAgentResult> {
      const { paneId: requestedPaneId, name, cwd, prompt, timeoutMs } =
        startOpts;
      if (!name || !cwd) {
        throw new Error("startGrokAgent requires name and cwd");
      }

      if (dryRun()) {
        return {
          agent: name,
          paneId: requestedPaneId || `dry-${name}`,
          dryRun: true,
        };
      }

      // herdr requires an existing shell pane. Create a workspace rooted at the
      // worktree and use its root pane (paneId from caller is a fallback label only).
      let paneId = requestedPaneId;
      try {
        const { stdout } = await run(
          [
            "workspace",
            "create",
            "--cwd",
            cwd,
            "--label",
            name,
            "--no-focus",
          ],
          { cwd },
        );
        const created = JSON.parse(stdout) as {
          result?: {
            root_pane?: { pane_id?: string };
            type?: string;
          };
        };
        const createdPane = created.result?.root_pane?.pane_id;
        if (typeof createdPane === "string" && createdPane.length > 0) {
          paneId = createdPane;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `herdr workspace create failed for cwd=${cwd}: ${msg}`,
        );
      }

      if (!paneId) {
        throw new Error(
          "herdr workspace create did not return root_pane.pane_id",
        );
      }

      const startArgs = [
        "agent",
        "start",
        name,
        "--kind",
        "grok",
        "--pane",
        paneId,
      ];
      if (timeoutMs !== undefined) {
        startArgs.push("--timeout", String(timeoutMs));
      }

      await run(startArgs, { cwd });

      if (prompt) {
        await run(["agent", "prompt", name, prompt], { cwd });
      }

      return { agent: name, paneId };
    },

    async waitUntil(waitOpts: WaitUntilOpts): Promise<void> {
      const { agent, states, timeoutMs } = waitOpts;
      if (!agent) throw new Error("waitUntil requires agent");
      if (!states?.length) throw new Error("waitUntil requires states");

      if (dryRun()) return;

      const args = ["agent", "wait", agent];
      for (const state of states) {
        args.push("--until", state);
      }
      if (timeoutMs !== undefined) {
        args.push("--timeout", String(timeoutMs));
      }
      await run(args);
    },
  };
}
