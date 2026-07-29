defmodule SymphonyElixir.AgentBackend do
  @moduledoc """
  Behaviour for coding-agent backends (Codex app-server, Grok CLI, etc.).

  Neutral lifecycle so the orchestrator can route `agent.backend: codex | grok`
  without Codex-only IPC coupling.
  """

  @type workspace :: Path.t()
  @type session :: map()
  @type issue :: map()
  @type opts :: keyword()

  @type event_kind ::
          :session_started
          | :heartbeat
          | :turn_completed
          | :blocked
          | :input_required
          | :error
          | :notification
          | :usage

  @callback start_session(workspace(), opts()) :: {:ok, session()} | {:error, term()}
  @callback run_turn(session(), String.t(), issue(), opts()) :: {:ok, map()} | {:error, term()}
  @callback stop_session(session()) :: :ok

  @doc """
  Resolve configured backend module from settings (`agent.backend`).
  """
  @spec resolve(String.t() | atom() | nil) :: module()
  def resolve(nil), do: SymphonyElixir.Backends.CodexBackend
  def resolve("codex"), do: SymphonyElixir.Backends.CodexBackend
  def resolve(:codex), do: SymphonyElixir.Backends.CodexBackend
  def resolve("grok"), do: SymphonyElixir.Backends.GrokBackend
  def resolve(:grok), do: SymphonyElixir.Backends.GrokBackend

  def resolve(other) when is_binary(other) or is_atom(other) do
    raise ArgumentError, "unknown agent.backend=#{inspect(other)}; expected codex | grok"
  end
end
