import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  FORBIDDEN_ENV_NAMES,
  createHerdrClient,
  mapHerdrStatusToReap,
  parseAgentGetStdout,
  stripChildEnv,
} from "./herdr.js";
import { spawnGrokAgent } from "./spawn.js";

type HerdrLogEntry = {
  argv: string[];
  cwd: string;
  envKeys: string[];
  hasLinear: boolean;
  hasInfisical: boolean;
};

async function makeFakeHerdr(binDir: string, logPath: string): Promise<string> {
  const scriptPath = path.join(binDir, "herdr");
  // Records argv, process.cwd(), and whether forbidden secrets leaked into env.
  const script = `#!/usr/bin/env node
const fs = require("fs");
const entry = {
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  envKeys: Object.keys(process.env).sort(),
  hasLinear: Object.prototype.hasOwnProperty.call(process.env, "LINEAR_API_KEY"),
  hasInfisical: Object.prototype.hasOwnProperty.call(process.env, "INFISICAL_TOKEN"),
};
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(entry) + "\\n");

const args = process.argv.slice(2);
const isStatus = args.includes("status") || (args[0] === "status");
const isJson = args.includes("--json");

if (isStatus && isJson) {
  process.stdout.write(JSON.stringify({
    client: { version: "fake", session: null },
    server: { status: "running", running: true, session: null },
  }));
  process.exit(0);
}

// workspace create → return a root pane id (matches herdr 0.7.x shape)
if (args[0] === "workspace" && args[1] === "create") {
  process.stdout.write(JSON.stringify({
    id: "cli:workspace:create",
    result: {
      type: "workspace_created",
      root_pane: { pane_id: "wX:p1", cwd: process.cwd() },
      workspace: { workspace_id: "wX", label: "fake" },
    },
  }));
  process.exit(0);
}

// agent get → working status envelope
if (args[0] === "agent" && args[1] === "get") {
  const name = args[2] || "unknown";
  if (name === "missing-agent") {
    console.error("usage: herdr agent get <target>");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({
    id: "cli:agent:get",
    result: {
      type: "agent_info",
      agent: {
        name,
        agent_status: name === "idle-agent" ? "idle" : "working",
        pane_id: "wX:p1",
      },
    },
  }));
  process.exit(0);
}

// agent wait: succeed immediately
if (args[0] === "agent" && args[1] === "wait") {
  process.stdout.write(JSON.stringify({ state: "idle" }));
  process.exit(0);
}

// agent start / prompt / session: success
process.exit(0);
`;
  await writeFile(scriptPath, script, "utf8");
  await chmod(scriptPath, 0o755);
  return scriptPath;
}

async function readLog(logPath: string): Promise<HerdrLogEntry[]> {
  try {
    const text = await readFile(logPath, "utf8");
    return text
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as HerdrLogEntry);
  } catch {
    return [];
  }
}

describe("stripChildEnv", () => {
  it("drops LINEAR_API_KEY and vault keys from denylist", () => {
    const stripped = stripChildEnv({
      PATH: "/usr/bin",
      LINEAR_API_KEY: "lin_secret",
      INFISICAL_TOKEN: "vault",
      INFISICAL_CLIENT_SECRET: "sec",
      INFISICAL_CLIENT_ID: "id",
      INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET: "uacs",
      GITHUB_TOKEN: "gh",
      SAFE_VAR: "ok",
    });
    expect(stripped.PATH).toBe("/usr/bin");
    expect(stripped.SAFE_VAR).toBe("ok");
    expect(stripped.LINEAR_API_KEY).toBeUndefined();
    expect(stripped.INFISICAL_TOKEN).toBeUndefined();
    expect(stripped.INFISICAL_CLIENT_SECRET).toBeUndefined();
    expect(stripped.GITHUB_TOKEN).toBeUndefined();
    for (const name of FORBIDDEN_ENV_NAMES) {
      expect(stripped[name]).toBeUndefined();
    }
  });
});

describe("HerdrClient + spawn (fake herdr on PATH)", () => {
  let root: string;
  let binDir: string;
  let logPath: string;
  let workCwd: string;
  let prevPath: string | undefined;
  let prevDry: string | undefined;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "taic-herdr-"));
    binDir = path.join(root, "bin");
    workCwd = path.join(root, "work");
    logPath = path.join(root, "herdr.log");
    await writeFile(path.join(root, ".keep"), "");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(binDir, { recursive: true });
    await mkdir(workCwd, { recursive: true });
    await makeFakeHerdr(binDir, logPath);

    prevPath = process.env.PATH;
    prevDry = process.env.TAIC_HERDR_DRY_RUN;
    delete process.env.TAIC_HERDR_DRY_RUN;
    process.env.PATH = `${binDir}${path.delimiter}${prevPath ?? ""}`;
  });

  afterEach(async () => {
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    if (prevDry === undefined) delete process.env.TAIC_HERDR_DRY_RUN;
    else process.env.TAIC_HERDR_DRY_RUN = prevDry;
    await rm(root, { recursive: true, force: true });
  });

  it("startGrokAgent invokes herdr with --kind grok and cwd", async () => {
    const client = createHerdrClient({
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LINEAR_API_KEY: "must-not-leak",
        INFISICAL_TOKEN: "vault-must-not-leak",
        SAFE_OK: "1",
      },
    });

    const result = await client.startGrokAgent({
      paneId: "pane-1",
      name: "taic-TAIC-1",
      cwd: workCwd,
      prompt: "fix TAIC-1",
    });

    // Real pane id comes from workspace create, not the request fallback.
    expect(result.paneId).toBe("wX:p1");

    const entries = await readLog(logPath);
    expect(entries.length).toBeGreaterThan(0);

    const wsCreate = entries.find(
      (e) => e.argv[0] === "workspace" && e.argv[1] === "create",
    );
    expect(wsCreate).toBeDefined();
    expect(wsCreate!.argv).toContain("--cwd");
    expect(wsCreate!.argv).toContain(workCwd);

    const start = entries.find(
      (e) => e.argv[0] === "agent" && e.argv[1] === "start",
    );
    expect(start).toBeDefined();
    expect(start!.argv).toContain("--kind");
    expect(start!.argv).toContain("grok");
    expect(start!.argv).toContain("--pane");
    expect(start!.argv).toContain("wX:p1");
    expect(start!.argv).toContain("taic-TAIC-1");
    expect(start!.cwd).toBe(workCwd);

    // Secret isolation: child herdr process must not see tracker/vault keys
    for (const e of entries) {
      expect(e.hasLinear).toBe(false);
      expect(e.hasInfisical).toBe(false);
    }
  });

  it("TAIC_HERDR_DRY_RUN=1 skips real agent start", async () => {
    process.env.TAIC_HERDR_DRY_RUN = "1";
    const client = createHerdrClient({
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    });

    const result = await client.startGrokAgent({
      paneId: "pane-dry",
      name: "dry-agent",
      cwd: workCwd,
      prompt: "noop",
    });

    expect(result.dryRun).toBe(true);
    expect(result.agent).toBe("dry-agent");
    expect(result.paneId).toBe("pane-dry");

    const entries = await readLog(logPath);
    const start = entries.find(
      (e) => e.argv[0] === "agent" && e.argv[1] === "start",
    );
    expect(start).toBeUndefined();
  });

  it("ping returns true when herdr status reports server running", async () => {
    const client = createHerdrClient({
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    });
    await expect(client.ping()).resolves.toBe(true);
    const entries = await readLog(logPath);
    expect(entries.some((e) => e.argv.includes("status"))).toBe(true);
  });

  it("ensureSession passes --session name", async () => {
    const client = createHerdrClient({
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    });
    await client.ensureSession("taic-demo");
    const entries = await readLog(logPath);
    const hit = entries.find(
      (e) => e.argv.includes("--session") && e.argv.includes("taic-demo"),
    );
    expect(hit).toBeDefined();
  });

  it("waitUntil passes agent and --until states", async () => {
    const client = createHerdrClient({
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    });
    await client.waitUntil({
      agent: "taic-TAIC-1",
      states: ["idle", "done", "blocked"],
    });
    const entries = await readLog(logPath);
    const wait = entries.find(
      (e) => e.argv[0] === "agent" && e.argv[1] === "wait",
    );
    expect(wait).toBeDefined();
    expect(wait!.argv).toContain("taic-TAIC-1");
    expect(wait!.argv).toContain("--until");
    expect(wait!.argv).toContain("idle");
    expect(wait!.argv).toContain("done");
    expect(wait!.argv).toContain("blocked");
  });

  it("getAgentStatus parses herdr agent get envelope", async () => {
    const client = createHerdrClient({
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    });
    const working = await client.getAgentStatus("taic-8");
    expect(working.status).toBe("working");
    expect(working.paneId).toBe("wX:p1");
    expect(working.name).toBe("taic-8");

    const idle = await client.getAgentStatus("idle-agent");
    expect(idle.status).toBe("idle");

    const missing = await client.getAgentStatus("missing-agent");
    expect(missing.status).toBe("missing");
  });

  it("spawnGrokAgent ensures session then starts grok agent", async () => {
    const client = createHerdrClient({
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LINEAR_API_KEY: "host-only",
      },
    });

    const result = await spawnGrokAgent({
      client,
      session: "taic-demo",
      paneId: "pane-9",
      name: "agent-9",
      cwd: workCwd,
      prompt: "do work",
    });

    expect(result.agent).toBe("agent-9");
    const entries = await readLog(logPath);
    expect(
      entries.some(
        (e) => e.argv.includes("--session") && e.argv.includes("taic-demo"),
      ),
    ).toBe(true);
    const start = entries.find(
      (e) => e.argv[0] === "agent" && e.argv[1] === "start",
    );
    expect(start?.argv).toContain("grok");
    expect(start?.cwd).toBe(workCwd);
    for (const e of entries) {
      expect(e.hasLinear).toBe(false);
    }
  });
});

describe("parseAgentGetStdout + mapHerdrStatusToReap", () => {
  it("parses herdr 0.7 agent_info envelope", () => {
    const parsed = parseAgentGetStdout(
      JSON.stringify({
        id: "cli:agent:get",
        result: {
          type: "agent_info",
          agent: {
            name: "taic-8",
            agent_status: "working",
            pane_id: "wR:p1",
          },
        },
      }),
    );
    expect(parsed).toEqual({
      status: "working",
      name: "taic-8",
      paneId: "wR:p1",
    });
  });

  it("maps statuses for poll reaping", () => {
    expect(mapHerdrStatusToReap("done")).toBe("completed");
    expect(mapHerdrStatusToReap("idle")).toBe("completed");
    expect(mapHerdrStatusToReap("blocked")).toBe("blocked");
    expect(mapHerdrStatusToReap("missing")).toBe("failed");
    expect(mapHerdrStatusToReap("working")).toBeNull();
    expect(mapHerdrStatusToReap("unknown")).toBeNull();
  });
});
