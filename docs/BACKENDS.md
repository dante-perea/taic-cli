# Agent backends (taic-cli / Symphony fork)

## Routing

```yaml
agent:
  backend: codex   # or: grok
```

| Backend | Binary | Auth | Model defaults |
|---------|--------|------|----------------|
| **codex** | `codex app-server` | `codex login` (ChatGPT) | per Codex config |
| **grok** | `grok` CLI | **Subscription** via `grok --oauth` / device login (`~/.grok/auth.json`) | `grok-4.5` + `reasoning_effort: high` |

## Grok config

```yaml
grok:
  command: grok
  model: grok-4.5
  reasoning_effort: high   # low | medium | high | xhigh | max
  extra_args: ""           # optional extra CLI flags
```

Host login (once):

```bash
grok --oauth
# or interactive device login from `grok` welcome
grok models   # must list grok-4.5
```

## Secret isolation (enforced)

| | Codex | Grok |
|--|-------|------|
| Tracker PAT in agent env | stripped | stripped (`SecretIsolation`) |
| Linear mutations | host `linear_graphql` dynamicTool | host HTTP `/api/v1/agent-tools/linear_graphql` + ephemeral token |
| Infisical for agent to pull PAT | **forbidden** | **forbidden** |

Host starts with `LINEAR_API_KEY` in the **orchestrator** environment only. Agents get `SYMPHONY_HOST_TOOLS_URL` + `SYMPHONY_HOST_TOOLS_TOKEN` (short-lived), never the PAT.

## Feature parity notes

| Capability | Codex | Grok |
|------------|-------|------|
| Workspace-bound turns | yes (app-server) | yes (`--cwd`) |
| Unattended tools (edit/shell) | sandbox policies | `--always-approve` |
| Streaming events to orchestrator | JSON-RPC | streaming-json NDJSON |
| Token usage events | yes | yes (`type=end.usage`) |
| Host Linear GraphQL (no PAT in agent) | dynamicTools | **host tool API** (requires `server.port`) |
| Remote SSH workers | yes | **not yet** |
| Multi-turn continue | persistent app-server | repeated CLI invocations |

Remaining gaps: SSH remote workers; persistent Grok session (not PAT isolation).
