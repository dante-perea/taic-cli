# taic-daemon + `taic` CLI + taic-dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a host-side `taic` CLI and `taic-daemon` that poll Linear, schedule up to 5 herdr+grok runs with blocked-by DAG eligibility and git worktrees, persist runs in SQLite, and expose the same API to a Next.js `taic-dashboard`.

**Architecture:** Single long-running daemon process (poll loop + HTTP/unix API). CLI is a thin client over that API plus local onboard/doctor. No Symphony, no Redis. Linear is DAG SoT; SQLite is claim/run SoT.

**Tech Stack:** Node.js 22+, TypeScript, `tsx`/`tsc`, `better-sqlite3` or `node:sqlite` if available, `commander` or `citty` for CLI, native `http` or `hono` for API, `next` 15 for dashboard. Shell out to `herdr`, `git`, `grok`, `infisical` where needed.

**Spec:** `docs/superpowers/specs/2026-07-30-taic-daemon-design.md`

## Global Constraints

- Binary name: **`taic`** (repo name remains taic-cli).
- Dashboard product name: **`taic-dashboard`** (not taic-ops).
- No Symphony in the hot path.
- No Redis/Kafka/MQTT in v1.
- Concurrency cap **N = 5**.
- Dependency law: Linear **blocked-by**; cycle → no spawn for cycle members.
- Worktree **per issue** under company home.
- SQLite only for runs.
- Worker v1: **herdr + `--kind grok` only**.
- Linear PAT host-only; never inject into herdr/grok env.
- CLI-first: every dashboard action has a CLI equivalent.
- `taic onboard` configures Linear, grok OAuth/device, optional codex/Infisical, herdr, git mirror, daemon unit.
- Default company root: `~/taic/companies/<slug>/`.
- API bind: localhost or unix socket under company state dir.
- TDD: failing test before implementation for library logic (DAG, slots, sqlite).
- Commits: one logical commit per task when git identity is available; if commit fails due to missing user.email, leave changes staged and note in report.

## File map (new tree under repo root)

```
taic/                          # Node workspace root for greenfield (alongside elixir/)
  package.json                 # workspaces: packages/*
  packages/
    shared/                    # types, company.toml parse, paths
    daemon/                    # taic-daemon entry + poll/scheduler/herdr/linear/sqlite
    cli/                       # taic binary entry
    dashboard/                 # Next.js taic-dashboard
  tests/                       # integration if needed
```

Ship path: `npm run build` → `taic/packages/cli/dist/taic.js` + shebang wrapper `bin/taic`.

---

### Task 1: Workspace scaffold + shared company paths

**Files:**
- Create: `taic/package.json`
- Create: `taic/tsconfig.base.json`
- Create: `taic/packages/shared/package.json`
- Create: `taic/packages/shared/src/paths.ts`
- Create: `taic/packages/shared/src/company.ts`
- Create: `taic/packages/shared/src/index.ts`
- Create: `taic/packages/shared/src/company.test.ts`
- Create: `bin/taic` (stub pointing at cli once built)

**Interfaces:**
- Produces: `CompanyConfig` type; `defaultCompanyRoot(slug: string): string`; `parseCompanyToml(text: string): CompanyConfig`; `DEFAULT_MAX_CONCURRENT = 5`

- [ ] **Step 1: Write failing tests for company config defaults**

```typescript
// taic/packages/shared/src/company.test.ts
import { describe, it, expect } from "vitest";
import { parseCompanyToml, DEFAULT_MAX_CONCURRENT } from "./company.js";

describe("parseCompanyToml", () => {
  it("defaults max_concurrent to 5", () => {
    const cfg = parseCompanyToml(`
slug = "demo"
[linear]
project_slug = "symphony-smoke-01425fdc049b"
[agent]
max_concurrent = 5
`);
    expect(cfg.agent.maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT);
    expect(cfg.slug).toBe("demo");
    expect(cfg.linear.projectSlug).toBe("symphony-smoke-01425fdc049b");
  });
});
```

- [ ] **Step 2: Run test — expect fail**

Run: `cd taic && npm install && npm test -w @taic/shared`  
Expected: FAIL module not found or parseCompanyToml missing

- [ ] **Step 3: Implement minimal shared package**

Implement TOML parse via `@iarna/toml` or `smol-toml`. Export paths:

```typescript
export function companyHome(slug: string, base = process.env.HOME + "/taic/companies"): string {
  return `${base}/${slug}`;
}
```

- [ ] **Step 4: Tests pass**

Run: `cd taic && npm test -w @taic/shared`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add taic bin/taic
git commit -m "feat(taic): shared company config and paths scaffold"
```

---

### Task 2: SQLite runs store

**Files:**
- Create: `taic/packages/daemon/package.json`
- Create: `taic/packages/daemon/src/db.ts`
- Create: `taic/packages/daemon/src/db.test.ts`
- Create: `taic/packages/daemon/src/types.ts`

**Interfaces:**
- Consumes: company home path from shared
- Produces: `openDb(path): RunsDb`; `RunsDb.insertRun`, `listRuns`, `getRun`, `updateStatus`, `countActive`; status union `queued|starting|running|blocked|completed|failed|cancelled`

- [ ] **Step 1: Failing tests for insert + active count**

```typescript
it("counts only non-terminal runs as active", () => {
  const db = openDb(":memory:");
  db.insertRun({ id: "1", issueId: "a", issueIdentifier: "TAIC-1", status: "running", ... });
  db.insertRun({ id: "2", issueId: "b", issueIdentifier: "TAIC-2", status: "completed", ... });
  expect(db.countActive()).toBe(1);
});
```

- [ ] **Step 2: Run — fail**

Run: `cd taic && npm test -w @taic/daemon`

- [ ] **Step 3: Implement schema + methods with better-sqlite3**

Schema `runs` and `daemon_meta` as in design §5.5.

- [ ] **Step 4: Tests pass**

- [ ] **Step 5: Commit** `feat(taic): sqlite runs store for daemon`

---

### Task 3: DAG eligibility (blocked-by)

**Files:**
- Create: `taic/packages/daemon/src/scheduler.ts`
- Create: `taic/packages/daemon/src/scheduler.test.ts`

**Interfaces:**
- Produces: `type IssueNode = { id: string; identifier: string; state: string; blockedBy: string[] }`; `findReady(issues: IssueNode[], activeIssueIds: Set<string>, opts: { activeStates: string[]; doneStates: string[] }): IssueNode[]`; `findCycles(issues): string[][]`

- [ ] **Step 1: Failing tests**

```typescript
it("excludes issues whose blockers are not Done", () => {
  const issues = [
    { id: "1", identifier: "A", state: "Todo", blockedBy: [] },
    { id: "2", identifier: "B", state: "Todo", blockedBy: ["1"] },
  ];
  // A still Todo → B not ready
  expect(findReady(issues, new Set(), { activeStates: ["Todo"], doneStates: ["Done"] }).map(i => i.identifier)).toEqual(["A"]);
});

it("includes B when A is Done", () => {
  const issues = [
    { id: "1", identifier: "A", state: "Done", blockedBy: [] },
    { id: "2", identifier: "B", state: "Todo", blockedBy: ["1"] },
  ];
  expect(findReady(issues, new Set(), { activeStates: ["Todo"], doneStates: ["Done"] }).map(i => i.identifier)).toEqual(["B"]);
});

it("detects a simple cycle", () => {
  const issues = [
    { id: "1", identifier: "A", state: "Todo", blockedBy: ["2"] },
    { id: "2", identifier: "B", state: "Todo", blockedBy: ["1"] },
  ];
  expect(findCycles(issues).length).toBeGreaterThan(0);
});
```

- [ ] **Step 2–4:** implement + pass tests  
- [ ] **Step 5:** commit `feat(taic): blocked-by DAG ready-set scheduler`

---

### Task 4: Linear GraphQL client (poll + claim)

**Files:**
- Create: `taic/packages/daemon/src/linear.ts`
- Create: `taic/packages/daemon/src/linear.test.ts` (mock fetch)

**Interfaces:**
- Produces: `createLinearClient(opts: { apiKey: string; projectSlug: string })`; `fetchProjectIssues(): Promise<IssueNode[]>`; `setIssueState(issueId, stateId): Promise<void>`; resolve state names via team states query

- [ ] **Step 1:** test with mocked `fetch` that maps GraphQL payload → IssueNode with blockedBy  
- [ ] **Step 2–4:** implement  
- [ ] **Step 5:** commit `feat(taic): linear poll and state transition client`

**Note:** Never log apiKey. Read from `process.env.LINEAR_API_KEY` only inside daemon.

---

### Task 5: HTTP API `/v1/*`

**Files:**
- Create: `taic/packages/daemon/src/api.ts`
- Create: `taic/packages/daemon/src/api.test.ts`
- Create: `taic/packages/daemon/src/server.ts`

**Interfaces:**
- Produces: routes `GET /v1/health`, `/v1/status`, `/v1/runs`, `/v1/runs/:id`, `/v1/doctor`, `POST /v1/runs/:id/cancel`
- Status body includes `{ slots: { used, max: 5 }, lastPoll, herdrOk }`

- [ ] **Step 1:** supertest or undici against in-process server with memory db  
- [ ] **Step 2–4:** implement with hono or node:http  
- [ ] **Step 5:** commit `feat(taic): daemon HTTP API for CLI and dashboard`

---

### Task 6: CLI skeleton — doctor, status, runs list, daemon run

**Files:**
- Create: `taic/packages/cli/package.json`
- Create: `taic/packages/cli/src/main.ts`
- Create: `taic/packages/cli/src/client.ts`
- Create: `bin/taic` executable wrapper
- Create: `taic/packages/cli/src/cli.test.ts` (help text)

**Interfaces:**
- Consumes: API client → daemon base URL from env `TAIC_API` default `http://127.0.0.1:7421`
- Produces: commands `doctor`, `status`, `runs list|show|cancel`, `daemon run` (starts daemon in-process or spawns)

- [ ] **Step 1:** test `--help` includes onboard, doctor, status, runs, daemon  
- [ ] **Step 2–4:** implement commander/citty  
- [ ] **Step 5:** commit `feat(taic): CLI client surface for daemon API`

---

### Task 7: Worktree manager

**Files:**
- Create: `taic/packages/daemon/src/worktree.ts`
- Create: `taic/packages/daemon/src/worktree.test.ts` (temp git repo)

**Interfaces:**
- Produces: `ensureMirror(repoUrl, mirrorPath)`, `createIssueWorktree({ mirrorPath, runsDir, identifier }): { worktreePath, branch }`

- [ ] **Step 1:** init temp bare/mirror in test, create worktree for `TAIC-1`, assert branch exists  
- [ ] **Step 2–4:** shell `git` via `execFile`  
- [ ] **Step 5:** commit `feat(taic): per-issue git worktrees`

---

### Task 8: herdr client + grok spawn (with dry-run)

**Files:**
- Create: `taic/packages/daemon/src/herdr.ts`
- Create: `taic/packages/daemon/src/herdr.test.ts` (PATH fake herdr script)
- Create: `taic/packages/daemon/src/spawn.ts`

**Interfaces:**
- Produces: `HerdrClient` with `ping()`, `ensureSession(name)`, `startGrokAgent({ paneId, name, cwd, prompt })`, `waitUntil({ agent, states })`  
- Env for child: stripped of `LINEAR_API_KEY` and vault keys (explicit denylist)

- [ ] **Step 1:** fake `herdr` on PATH records args; assert `--kind grok` and cwd  
- [ ] **Step 2–4:** implement; support `TAIC_HERDR_DRY_RUN=1` to skip real agent  
- [ ] **Step 5:** commit `feat(taic): herdr grok spawn client with secret strip`

---

### Task 9: Poll loop orchestration (N=5)

**Files:**
- Create: `taic/packages/daemon/src/loop.ts`
- Create: `taic/packages/daemon/src/loop.test.ts`
- Modify: `taic/packages/daemon/src/main.ts` entry

**Interfaces:**
- Produces: `runPollCycle(ctx): Promise<void>` fills slots using scheduler + linear + worktree + herdr; reaps finished runs

- [ ] **Step 1:** mock linear + herdr; two ready issues with maxConcurrent=1 → only one starting  
- [ ] **Step 2–4:** wire loop; default poll 5000ms  
- [ ] **Step 5:** commit `feat(taic): poll loop claim spawn reap with N=5`

---

### Task 10: `taic onboard` + doctor probes

**Files:**
- Create: `taic/packages/cli/src/onboard.ts`
- Create: `taic/packages/cli/src/doctor.ts`
- Create: `taic/packages/cli/src/onboard.test.ts` (dry-run mode)

**Interfaces:**
- Produces: interactive/non-interactive onboard writing `company.toml`; doctor checks linear env, grok binary, herdr ping, sqlite path, slots

- [ ] **Step 1:** `TAIC_ONBOARD_DRY=1 taic onboard --slug demo` creates files without network  
- [ ] **Step 2–4:** implement probes  
- [ ] **Step 5:** commit `feat(taic): onboard and doctor`

---

### Task 11: taic-dashboard Next.js MVP

**Files:**
- Create: `taic/packages/dashboard/*` (create-next-app)
- Create: pages/app routes for `/`, `/runs`, `/runs/[id]`, `/doctor`
- Fetch from `TAIC_API` / `NEXT_PUBLIC_TAIC_API`

**Interfaces:**
- Consumes: GET `/v1/status`, `/v1/runs`, `/v1/doctor`

- [ ] **Step 1:** render with mock fetch in vitest or playwright smoke  
- [ ] **Step 2–4:** implement UI sections: running now, recently completed, needs you  
- [ ] **Step 5:** commit `feat(taic-dashboard): live runs and doctor pages`

---

### Task 12: User systemd unit template + README

**Files:**
- Create: `taic/packaging/taic-daemon.service`
- Create: `taic/README.md` (how to onboard, run daemon, open dashboard)
- Modify: root `README.md` pointer if needed

- [ ] **Step 1:** document install paths  
- [ ] **Step 2:** unit `ExecStart=/path/to/taic daemon run --slug %i`  
- [ ] **Step 3:** commit `docs(taic): systemd unit and operator README`

---

## Spec coverage checklist

| Spec requirement | Task(s) |
|---|---|
| Host daemon poll Linear | 4, 9 |
| N=5 | 2, 9 |
| blocked-by DAG | 3 |
| worktree per issue | 7 |
| herdr+grok | 8, 9 |
| SQLite | 2 |
| no Redis | all |
| `taic` CLI verbs | 6, 10 |
| onboard | 10 |
| taic-dashboard | 11 |
| secret strip | 8 |
| API shared | 5, 6, 11 |
| systemd | 12 |

## Execution notes for SDD

- Work on a **feature branch** `feat/taic-daemon` off current main (not force-push).
- Prefer **worktree isolation** if `using-git-worktrees` available.
- If `git commit` fails (no identity), implementer reports DONE_WITH_CONCERNS and leaves tree clean/staged.
- Do not implement Symphony changes in these tasks.
