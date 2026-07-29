---
tracker:
  kind: linear
  provider:
    project_slug: "symphony-smoke-01425fdc049b"
    api_key: $LINEAR_API_KEY
  required_labels: []
  active_states:
    - Todo
    - In Progress
  terminal_states:
    - Done
    - Canceled
    - Cancelled
    - Duplicate
polling:
  interval_ms: 5000
workspace:
  root: ~/code/symphony-workspaces
hooks:
  after_create: |
    printf '# taic-cli grok smoke\n' > README.md
agent:
  backend: grok
  max_concurrent_agents: 2
  max_turns: 8
grok:
  command: grok
  model: grok-4.5
  reasoning_effort: high
codex:
  command: codex --config shell_environment_policy.inherit=all app-server
  approval_policy: never
server:
  port: 4000
---

You are working on Linear ticket `{{ issue.identifier }}` via **Grok 4.5** (subscription auth).

Title: {{ issue.title }}
State: {{ issue.state }}
URL: {{ issue.url }}

Description:
{% if issue.description %}
{{ issue.description }}
{% else %}
No description.
{% endif %}

## Unattended rules

1. Do not ask a human.
2. Prefer host tools available in Grok CLI; for Linear mutations use Linear MCP if configured, otherwise write a clear workpad file and leave state transitions to post-run host policy when MCP is missing.
3. Move work forward: In Progress → workpad (`## Codex Workpad` + smoke: ok + ISO UTC) → Done when acceptance met.
