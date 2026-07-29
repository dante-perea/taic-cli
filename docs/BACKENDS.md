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

## Feature parity notes

| Capability | Codex | Grok |
|------------|-------|------|
| Workspace-bound turns | yes (app-server) | yes (`--cwd`) |
| Unattended tools (edit/shell) | sandbox policies | `--always-approve` |
| Streaming events to orchestrator | JSON-RPC | streaming-json NDJSON |
| Token usage events | yes | yes (`type=end.usage`) |
| Host `linear_graphql` dynamicTools | yes | **no** (use Linear MCP in Grok config or post-run Tracker) |
| Remote SSH workers | yes | **not yet** |
| Multi-turn continue | yes | yes (`agent.max_turns`) |

Goal: everything required for unattended ticket work should be available on both paths; remaining gaps are listed above and tracked for closure.
