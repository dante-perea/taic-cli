# taic — host CLI, daemon, and dashboard

Greenfield Node/TypeScript control plane for **The Autonomous AI Company**.

| Piece | Role |
|-------|------|
| **`taic`** | CLI (onboard, doctor, status, runs, daemon) |
| **`taic-daemon`** | Long-running poll + claim + herdr/grok spawn (N=5) |
| **`taic-dashboard`** | Next.js operator UI (same HTTP API as CLI) |

Symphony (`elixir/`) is out of scope here. Linear **blocked-by** is the DAG source of truth. Run state is **SQLite only** (no Redis).

## Requirements

- Node.js **22+**
- `herdr` and `grok` on `PATH` for live agent spawn
- Host-held **`LINEAR_API_KEY`** (Linear PAT) — never injected into agent panes
- Optional: Infisical on the host for secret export into the *user session / unit*, not into workers

## Install paths

| Path | Purpose |
|------|---------|
| This tree: `taic-cli/taic/` | npm workspaces (`packages/cli`, `daemon`, `dashboard`, `shared`) |
| `bin/taic` (repo root) | Wrapper → `tsx` CLI sources or built `dist` |
| `~/taic/companies/<slug>/` | Company home (`company.toml`, `state/`, `repos/`, `runs/`) |
| `~/.local/bin/taic` | Recommended install link for systemd `ExecStart` |
| `~/.config/systemd/user/taic-daemon@.service` | User template unit |
| `~/.config/taic/<slug>.env` | Host secrets for the unit (`LINEAR_API_KEY=…`) |
| Default API | `http://127.0.0.1:7421` (`TAIC_API`) |
| Default SQLite | `~/.local/state/taic/runs.sqlite` (override with `TAIC_DB`) |

### Build / link

```bash
cd taic
npm install
# optional: npm run build

# From repo root (parent of taic/):
ln -sfn "$(pwd)/bin/taic" ~/.local/bin/taic
export PATH="$HOME/.local/bin:$PATH"
taic --help
```

## Environment

| Variable | Who | Purpose |
|----------|-----|---------|
| **`LINEAR_API_KEY`** | host / daemon only | Linear GraphQL; **do not** pass to herdr/grok |
| **`TAIC_API`** | CLI, dashboard | Daemon base URL (default `http://127.0.0.1:7421`) |
| **`TAIC_COMPANY_SLUG`** | daemon / doctor | Company under `~/taic/companies/<slug>` |
| **`TAIC_COMPANY_TOML`** | daemon | Override path to `company.toml` |
| **`TAIC_DB`** | daemon / doctor | SQLite runs DB path |
| **`TAIC_LINEAR_PROJECT_SLUG`** | onboard / daemon | Linear project if not only from TOML |
| **`TAIC_ONBOARD_DRY`** | onboard | `1` / `true` / `yes` → local files only, no network |
| **`NEXT_PUBLIC_TAIC_API`** | dashboard (browser) | Same as `TAIC_API` for Next.js |

Secret isolation: the daemon strips `LINEAR_API_KEY` and vault-style keys from herdr child env. Agents use `taic …` for host-mediated company actions.

## Onboard

Creates (or reuses) company home and `company.toml`:

```bash
# Dry / CI-safe (no network):
TAIC_ONBOARD_DRY=1 taic onboard --slug demo --project-slug my-linear-project

# Live flags (probes still primarily via doctor in v1):
taic onboard --slug demo --project-slug my-linear-project
```

Layout:

```text
~/taic/companies/<slug>/
  company.toml
  state/
  repos/
  runs/
```

Idempotent: existing valid `company.toml` is left unchanged.

## Doctor

Structured health JSON (exit 0 when checks pass):

```bash
taic doctor --slug demo
taic doctor --slug demo --daemon   # also merge GET /v1/doctor from running daemon
```

Checks include: Linear env (`LINEAR_API_KEY`), grok/herdr presence, sqlite path, company.toml, slots config.

## Daemon

Foreground (dev):

```bash
export LINEAR_API_KEY=lin_…   # host shell only
taic daemon run --slug demo --host 127.0.0.1 --port 7421
```

Poll loop starts when Linear key + project slug + company paths (mirror, runs dir) are configured.

### systemd (user template)

Unit template: [`packaging/taic-daemon.service`](packaging/taic-daemon.service)

```bash
mkdir -p ~/.config/systemd/user ~/.config/taic
cp packaging/taic-daemon.service ~/.config/systemd/user/taic-daemon@.service
# Edit ExecStart if taic is not at ~/.local/bin/taic

# Host secrets for instance "demo":
printf 'LINEAR_API_KEY=%s\n' "$LINEAR_API_KEY" > ~/.config/taic/demo.env
chmod 600 ~/.config/taic/demo.env

systemctl --user daemon-reload
systemctl --user enable --now taic-daemon@demo
systemctl --user status taic-daemon@demo
journalctl --user -u taic-daemon@demo -f
```

`%i` is the company slug. `ExecStart` runs:

```text
…/taic daemon run --slug %i --host 127.0.0.1 --port 7421
```

Enable lingering if the unit should survive logout: `loginctl enable-linger "$USER"`.

## CLI surface (API client)

With the daemon listening:

```bash
export TAIC_API=http://127.0.0.1:7421   # optional; this is the default

taic status
taic runs list
taic runs show <id>
taic runs cancel <id>
```

Global flag: `taic --api http://127.0.0.1:7421 status`.

## Dashboard (`taic-dashboard`)

```bash
cd packages/dashboard
# or from workspace root:
export TAIC_API=http://127.0.0.1:7421
export NEXT_PUBLIC_TAIC_API=http://127.0.0.1:7421
npm run dev -w taic-dashboard
# → http://127.0.0.1:3000
```

| Route | Content |
|-------|---------|
| `/` | Live home: slots / summary |
| `/runs` | Running · needs you · completed |
| `/runs/[id]` | Run detail + Linear link |
| `/doctor` | Health from `/v1/doctor` |

Dashboard is read-heavy; every action remains available via `taic` for agents in herdr panes.

## API (daemon)

```text
GET  /v1/health
GET  /v1/status
GET  /v1/runs?status=
GET  /v1/runs/:id
POST /v1/runs/:id/cancel
GET  /v1/doctor
```

Bind: localhost TCP (default `127.0.0.1:7421`). CLI and dashboard share this surface.

## Quick start checklist

1. `cd taic && npm install` · link `bin/taic` → `~/.local/bin/taic`
2. `TAIC_ONBOARD_DRY=1 taic onboard --slug <slug> --project-slug <linear-project>`
3. Put `LINEAR_API_KEY` in the host environment or `~/.config/taic/<slug>.env`
4. `taic doctor --slug <slug>` → fix reds
5. `taic daemon run --slug <slug>` **or** enable `taic-daemon@<slug>`
6. `taic status` / open dashboard with `TAIC_API` pointed at the daemon

## Design / plan

- Spec: [`../docs/superpowers/specs/2026-07-30-taic-daemon-design.md`](../docs/superpowers/specs/2026-07-30-taic-daemon-design.md)
- Plan: [`../docs/superpowers/plans/2026-07-30-taic-daemon.md`](../docs/superpowers/plans/2026-07-30-taic-daemon.md)
