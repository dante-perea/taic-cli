import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseCompanyToml, DEFAULT_MAX_CONCURRENT } from "@taic/shared";
import { runOnboard, isOnboardDry } from "./onboard.js";
import { runDoctor, type DoctorDeps } from "./doctor.js";

const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    const d = temps.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
  delete process.env.TAIC_ONBOARD_DRY;
});

function tempBase(): string {
  const d = mkdtempSync(join(tmpdir(), "taic-onboard-"));
  temps.push(d);
  return d;
}

describe("isOnboardDry", () => {
  it("is true when TAIC_ONBOARD_DRY=1", () => {
    expect(isOnboardDry({ TAIC_ONBOARD_DRY: "1" })).toBe(true);
    expect(isOnboardDry({ TAIC_ONBOARD_DRY: "true" })).toBe(true);
    expect(isOnboardDry({})).toBe(false);
  });
});

describe("runOnboard dry mode", () => {
  it("TAIC_ONBOARD_DRY=1 creates company.toml without network", async () => {
    const base = tempBase();
    const result = await runOnboard({
      slug: "demo",
      projectSlug: "symphony-smoke-test",
      base,
      env: { TAIC_ONBOARD_DRY: "1", HOME: base },
    });

    expect(result.dry).toBe(true);
    expect(existsSync(result.companyTomlPath)).toBe(true);
    expect(existsSync(result.companyHome)).toBe(true);
    expect(existsSync(join(result.companyHome, "state"))).toBe(true);
    expect(existsSync(join(result.companyHome, "repos"))).toBe(true);
    expect(existsSync(join(result.companyHome, "runs"))).toBe(true);

    const text = readFileSync(result.companyTomlPath, "utf8");
    const cfg = parseCompanyToml(text);
    expect(cfg.slug).toBe("demo");
    expect(cfg.linear.projectSlug).toBe("symphony-smoke-test");
    expect(cfg.agent.maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT);
  });

  it("is idempotent when company.toml already exists", async () => {
    const base = tempBase();
    const first = await runOnboard({
      slug: "demo",
      projectSlug: "proj-a",
      base,
      dry: true,
    });
    const second = await runOnboard({
      slug: "demo",
      projectSlug: "proj-b",
      base,
      dry: true,
    });
    expect(second.companyTomlPath).toBe(first.companyTomlPath);
    const cfg = parseCompanyToml(readFileSync(first.companyTomlPath, "utf8"));
    // Existing file is left intact (idempotent skip rewrite of project slug)
    expect(cfg.linear.projectSlug).toBe("proj-a");
  });

  it("defaults project slug when omitted in dry mode", async () => {
    const base = tempBase();
    const result = await runOnboard({
      slug: "acme",
      base,
      dry: true,
    });
    const cfg = parseCompanyToml(readFileSync(result.companyTomlPath, "utf8"));
    expect(cfg.slug).toBe("acme");
    expect(cfg.linear.projectSlug.length).toBeGreaterThan(0);
  });
});

describe("runDoctor probes", () => {
  const passDeps = (overrides: Partial<DoctorDeps> = {}): DoctorDeps => ({
    which: async (bin) => (bin === "grok" || bin === "herdr" ? `/usr/bin/${bin}` : null),
    herdrPing: async () => true,
    ...overrides,
  });

  it("reports linear env, grok, herdr, sqlite, slots", async () => {
    const base = tempBase();
    const home = join(base, "demo");
    await runOnboard({
      slug: "demo",
      projectSlug: "p1",
      base,
      dry: true,
    });
    const dbPath = join(home, "state", "daemon.sqlite");

    const result = await runDoctor({
      env: { LINEAR_API_KEY: "lin_test_key", HOME: base },
      companySlug: "demo",
      companyBase: base,
      dbPath,
      deps: passDeps(),
    });

    const names = result.checks.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining(["linear_env", "grok", "herdr", "sqlite", "slots"]),
    );
    expect(result.checks.find((c) => c.name === "linear_env")?.ok).toBe(true);
    expect(result.checks.find((c) => c.name === "grok")?.ok).toBe(true);
    expect(result.checks.find((c) => c.name === "herdr")?.ok).toBe(true);
    expect(result.checks.find((c) => c.name === "sqlite")?.ok).toBe(true);
    expect(result.checks.find((c) => c.name === "slots")?.ok).toBe(true);
    expect(result.ok).toBe(true);
  });

  it("fails linear_env when LINEAR_API_KEY missing", async () => {
    const result = await runDoctor({
      env: {},
      deps: passDeps(),
    });
    const linear = result.checks.find((c) => c.name === "linear_env");
    expect(linear?.ok).toBe(false);
    expect(result.ok).toBe(false);
  });

  it("fails grok when binary missing", async () => {
    const result = await runDoctor({
      env: { LINEAR_API_KEY: "k" },
      deps: passDeps({
        which: async (bin) => (bin === "herdr" ? "/usr/bin/herdr" : null),
      }),
    });
    expect(result.checks.find((c) => c.name === "grok")?.ok).toBe(false);
    expect(result.ok).toBe(false);
  });
});
