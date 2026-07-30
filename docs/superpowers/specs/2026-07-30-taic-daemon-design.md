# Design: taic-daemon, `taic` CLI, and taic-dashboard

**Date:** 2026-07-30  
**Status:** approved in brainstorming (pending user review of this written spec)  
**Product repo:** `dante-perea/taic-cli`  
**Binary alias:** `taic`  
**Path:** C — hybrid company OS (single-operator)

---

## 1. Problem

Operators want always-on autonomy:

1. Work appears in **Linear** (human UI or future email ingress).
2. Something **claims** eligible issues, respects **dependencies**, and runs coding agents.
3. Agents work on the **same codebase** without trampling each other.
4. Humans see **live status** and **needs-you** items.
5. **Local LLMs in herdr** can operate the company via **terminal commands**, not a private API only a UI knows.

Symphony is **out of scope** for this design. The long-running engine is **`taic-daemon`**. The control surface is **`taic`**. The operator UI is **`taic-dashboard`** (Next.js). Execution is **herdr + grok** only in v1.

---

## 2. Goals and non-goals

### Goals (v1)

- Host **systemd** (or user) service: `taic-daemon`.
- **Poll** Linear GraphQL for a configured project; no webhooks required.
- **Claim + spawn** up to **N = 5** concurrent agents.
- Dependency law: Linear **blocked-by** is the DAG source of truth.
- Isolation: **git worktree + branch per issue**.
- Worker: **herdr** pane, `agent start --kind grok`, prompt/wait.
- Durable run state: **SQLite only** (no Redis/Kafka/MQTT in v1).
- **`taic onboard`**: Linear, grok OAuth/device, optional codex/Infisical, herdr session, git mirror, daemon unit, doctor.
- Every action available as **`taic …`** so herdr agents can drive the company from the shell.
- **`taic-dashboard`**: Next.js read-heavy live view (units of autonomy, running, completed, needs you); same API as CLI; no exclusive powers.

### Non-goals (v1)

- Symphony orchestrator (replaced by daemon for this path).
- Redis, MQTT, Kafka, or Dockerized herdr.
- Email ingress (later: creates Linear issues only; does not bypass DAG).
- Multi-host distributed claim.
- Codex/Cursor/Claude as auto-routed workers (optional onboard probes only; spawn path is grok).
- In-browser PTY, voice “press to talk”, LLM AVA prose (template summary ok).
- Multi-tenant SaaS.

---

## 3. Key decisions

| Decision | Choice | Rationale |
|---|---|---|
| Orchestrator | `taic-daemon`, not Symphony | Single owner for claim+spawn; simpler Path C cut |
| Worker | herdr + grok only | Host logins, attach/radar, multi-kind later via `--kind` |
| Ingress v1 | Linear poll | No tunnel; email is backlog filler later |
| Concurrency | N = 5 | Parallel ready work; still simple slot semaphore |
| Dependencies | Linear blocked-by = DAG | No second graph store; cycle-check in scheduler |
| Isolation | Worktree per issue | Safe same-repo concurrency |
| Run state | SQLite | Single-host durability; restart-safe claims |
| Control plane | `taic` CLI first | Agents and humans share one surface |
| UI name | `taic-dashboard` | Not taic-ops |
| Onboard | `taic onboard` | One path for Linear, grok, herdr, Infisical refs, daemon |
| Message bus | None in v1 | Queue = Linear Todo + ready set |

---

## 4. Architecture

```
Human / herdr agent
        │  shell
        ▼
   taic (CLI)  ──────────────────────────────┐
        │ local HTTP or unix socket            │
        ▼                                      │
  taic-daemon (systemd)                        │
   · poll Linear                               │
   · DAG eligibility (blocked-by)              │
   · claim (In Progress)                       │
   · worktree + branch                         │
   · herdr start --kind grok                   │
   · reap → Done / Blocked / failed            │
   · SQLite runs                               │
        │                                      │
        ├──────── herdr session taic-<slug>    │
        ├──────── git repos + runs/            │
        └──────── Linear GraphQL (host PAT)    │
                                               │
  taic-dashboard (Next.js) ◄── same /v1 API ───┘
```

**Secret isolation:** Linear PAT and Infisical live on the **host** for daemon/CLI only. Grok panes do **not** receive `LINEAR_API_KEY`. Agents call `taic …` for company/Linear side effects when needed.

---

## 5. Components

### 5.1 `taic` CLI (binary)

Primary **verb** surface. Subcommands map 1:1 to daemon capabilities (local client).

| Command | Purpose |
|---|---|
| `taic onboard` | First-run / repair connections |
| `taic doctor` | Structured health (JSON + human) |
| `taic status` | Slots used/5, last poll, summary |
| `taic daemon run\|start\|stop\|status` | Daemon lifecycle |
| `taic runs list\|show\|cancel` | Inspect/control runs |
| `taic attach <id>` | Wrapper to herdr attach |
| `taic company show\|set` | company.toml |
| `taic issue ready` | Debug eligibility after DAG |
| Later | `taic comment`, `taic done` (agent-safe Linear via host) |

### 5.2 `taic onboard`

Idempotent steps (skip if healthy):

1. Company home + `company.toml` (slug, Linear project, N=5, poll interval, repo URL, herdr session name).
2. Linear: API key via Infisical ref or env; GraphQL probe; team/project selection.
3. Grok: binary present; OAuth/device; `grok models` includes configured model (default `grok-4.5`).
4. Codex: optional probe (`codex login`); not required for v1 spawn.
5. Infisical: optional CLI status; document which keys are refs only.
6. herdr: pin version/protocol; ensure session `taic-<slug>`; socket path; ping.
7. Git: clone/fetch mirror under company `repos/`.
8. Install user systemd unit for `taic daemon run`.
9. Optional dashboard env pointing at daemon API.
10. `taic doctor` must pass (exit 0).

### 5.3 `taic-daemon`

Single process poll loop (Approach A):

```
every poll_interval:
  issues, relations = linear.fetch(project)
  dag = build(blocked_by); fail-closed on cycles (log + skip cycle members)
  ready = Todo ∧ all blockers Done ∧ no active/queued run row
  while active_count < 5 and ready:
    pick(issue)  # priority then created_at
    claim Linear → In Progress
    create worktree + branch
    herdr pane + agent start --kind grok + prompt
    insert/update SQLite run = running
  reap active runs via herdr status
    completed → Linear Done, free slot
    blocked → Linear Blocked (or comment + status), Needs you
    failed → free slot, comment, optional retry policy (v1: no auto-retry storm)
```

### 5.4 Workspace layout

```
~/taic/companies/<slug>/
  company.toml
  state/daemon.sqlite
  repos/<repo>/              # fetch base
  runs/<IDENTIFIER>/         # worktree checkout
```

Branch naming: `taic/<identifier>-<short-slug>` (stable, unique per run attempt if needed).

### 5.5 SQLite schema (logical)

**runs**

- `id` TEXT PK  
- `issue_id`, `issue_identifier`  
- `status` TEXT: `queued | starting | running | blocked | completed | failed | cancelled`  
- `worktree_path`, `branch`  
- `herdr_session`, `pane_id`, `agent_name`  
- `started_at`, `ended_at`, `last_event_at`  
- `turn_count` INTEGER  
- `error_summary` TEXT  
- `linear_state_at_claim` TEXT  
- `issue_title`, `issue_url` (cached for dashboard)

**daemon_meta**

- `last_poll_at`, `last_poll_ok`, `herdr_ok`, `schema_version`

No edges table in v1 (DAG from Linear each poll).

### 5.6 `taic-dashboard` (Next.js)

| Route | Content |
|---|---|
| `/` | Live home: autonomy count, summary line, counters |
| `/runs` | Right now / recently completed / needs you |
| `/runs/[id]` | Detail + Linear link + attach hint |
| `/doctor` | Health from `/v1/doctor` |

Auth: localhost bind default; optional shared secret if tunneled.

---

## 6. HTTP API (daemon; CLI + dashboard)

```
GET  /v1/health
GET  /v1/status              # { slots: {used, max:5}, last_poll, herdr_ok }
GET  /v1/runs?status=
GET  /v1/runs/:id
POST /v1/runs/:id/cancel     # optional but recommended v1
GET  /v1/doctor              # structured checks matching taic doctor
```

Transport: `127.0.0.1` TCP port from company.toml **or** unix socket under company state dir. CLI prefers socket when configured.

---

## 7. Dependency (DAG) rules

- **SoT:** Linear issue relations `blockedBy` / `blocks`.
- **Eligible:** state in configured active set (default **Todo** for new claims; **In Progress** only if reclaiming our run), all `blockedBy` issues in terminal **Done**, not already in a non-terminal local run, project match.
- **Cycles:** detect; do not spawn any member of a cycle; surface in doctor/logs.
- **Parent/sub-issues:** do not auto-spawn pure parents if they have open children (leaf-only policy); parent progress is human/Linear.
- **No second DAG database.**

---

## 8. Error handling

| Failure | Behavior |
|---|---|
| herdr down | No new spawns; doctor red; running → unknown/blocked after timeout |
| grok auth missing | Spawn fails; run=failed; optional Linear comment |
| Linear API error | Backoff poll; no claim |
| Worktree failure | Revert claim if possible; run=failed; free slot |
| Daemon crash | systemd restart; reconcile SQLite vs herdr vs Linear |
| Slot full | Eligible issues remain Todo until slot free |

---

## 9. Testing strategy

- **Unit:** ready-set selection, cycle detection, N=5 cap, status transitions.
- **Integration:** fake Linear HTTP + fake `herdr` CLI; sqlite temp dir.
- **CLI:** help + doctor JSON schema stable for agents.
- **Smoke (manual/CI optional):** onboard dry-run; one issue → worktree → grok with host credentials.

---

## 10. Security

- Host-only secrets for Linear/Infisical.
- Grok uses existing host subscription auth (`~/.grok`).
- Dashboard and API not exposed publicly without auth + tunnel policy.
- Agents never instructed to read Infisical for tracker PATs; use `taic` for company actions.

---

## 11. Future extensions (explicitly deferred)

| Extension | Hook |
|---|---|
| Email → Linear | Ingress adapter → issue create only |
| Linear webhooks | Replace/supplement poll |
| Redis pub/sub | Dashboard fan-out only; not claim SoT |
| Multi-kind workers | herdr `--kind codex|cursor|…` + routing labels |
| GitHub PR metrics on dashboard | Optional enricher |
| AVA LLM summary | Prompt over `/v1/status` + runs |

---

## 12. Open questions

None blocking v1. Deferred product choices:

- Exact Linear states for “Blocked” vs leaving Todo when waiting on deps (recommend: leave Todo until ready; use Blocked only for agent/human blockers mid-run).
- Worktree retention after Done (delete vs keep until PR merge) — default: delete worktree after successful Done unless `company.toml` sets `retain_worktrees = true`.

---

## 13. PR Plan

Incremental, each independently reviewable.

### PR1 — CLI scaffold + company home + doctor stubs
- **Affects:** `taic` binary skeleton, `company.toml` schema, `taic doctor`/`company show`
- **Deps:** none
- **Desc:** Repo layout under `dante-perea/taic-cli` for daemon/cli (beyond Symphony fork tree if colocated); no spawn yet

### PR2 — SQLite runs store + daemon skeleton + systemd unit
- **Affects:** daemon process, sqlite migrations, `taic daemon run`
- **Deps:** PR1
- **Desc:** Poll loop shell with empty scheduler; health endpoints

### PR3 — Linear client + DAG eligibility + claim
- **Affects:** Linear GraphQL, blocked-by, claim/In Progress, `taic issue ready`
- **Deps:** PR2
- **Desc:** No herdr yet; can dry-run claims with feature flag

### PR4 — Worktree manager + herdr client + grok spawn/reap
- **Affects:** git worktree, herdr session/pane/agent, N=5, reap → Done/Blocked
- **Deps:** PR3
- **Desc:** End-to-end autonomy path

### PR5 — `taic onboard` full flow
- **Affects:** onboard wizard, Infisical optional, grok/herdr probes
- **Deps:** PR4 (or parallel after PR2 with mocks)
- **Desc:** Fail-closed setup for a new machine

### PR6 — `taic-dashboard` Next.js MVP
- **Affects:** `dashboard/` app, consume `/v1/*`
- **Deps:** PR2 API surface (full with PR4 data)
- **Desc:** Live runs + needs you + doctor page (mock visual parity progressive)

### PR7 — Agent-safe Linear helpers + docs
- **Affects:** `taic comment`/`done` if needed, BACKENDS/onboard docs, playbook for herdr agents
- **Deps:** PR4
- **Desc:** Document “operate company via taic in pane”

---

## 14. Success criteria (v1)

1. `taic onboard` + `taic doctor` green on a machine with Linear + grok + herdr.
2. Create 2+ Linear issues with blocked-by; only unblocked issues run; never exceed 5 concurrent.
3. Same repo: concurrent runs use distinct worktrees/branches.
4. Restart daemon: no double-spawn of same issue; slots reconcile.
5. `taic status` / `taic runs list` match dashboard `/runs`.
6. Grok pane env has no `LINEAR_API_KEY`.

---

## Document history

| Version | Date | Notes |
|---|---|---|
| 0.1 | 2026-07-30 | Brainstorm consensus → written spec |
