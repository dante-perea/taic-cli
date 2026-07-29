defmodule SymphonyElixir.Backends.CodexBackend do
  @moduledoc """
  Thin `AgentBackend` adapter over `SymphonyElixir.Codex.AppServer`.

  Preserves dynamicTools, approvals, token usage, and host-side tracker tools.
  """

  @behaviour SymphonyElixir.AgentBackend

  alias SymphonyElixir.Codex.AppServer

  @impl true
  def start_session(workspace, opts \\ []) do
    AppServer.start_session(workspace, opts)
  end

  @impl true
  def run_turn(session, prompt, issue, opts \\ []) do
    AppServer.run_turn(session, prompt, issue, opts)
  end

  @impl true
  def stop_session(session) do
    AppServer.stop_session(session)
  end
end
