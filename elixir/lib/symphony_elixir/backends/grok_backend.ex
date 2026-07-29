defmodule SymphonyElixir.Backends.GrokBackend do
  @moduledoc """
  `AgentBackend` for Grok 4.5 (high reasoning) via host `grok` CLI.

  Auth: grok.com subscription through existing host login (`grok --oauth` / device flow).
  Does not require `XAI_API_KEY` when `~/.grok/auth.json` is present.
  """

  @behaviour SymphonyElixir.AgentBackend

  alias SymphonyElixir.Grok.CLI

  @impl true
  def start_session(workspace, opts \\ []) do
    CLI.start_session(workspace, opts)
  end

  @impl true
  def run_turn(session, prompt, issue, opts \\ []) do
    CLI.run_turn(session, prompt, issue, opts)
  end

  @impl true
  def stop_session(session) do
    CLI.stop_session(session)
  end
end
