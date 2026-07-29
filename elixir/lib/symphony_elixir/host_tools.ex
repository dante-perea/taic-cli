defmodule SymphonyElixir.HostTools do
  @moduledoc """
  Ephemeral host-side tool credentials for agent children (Grok path).

  Agents receive only `SYMPHONY_HOST_TOOLS_URL` + `SYMPHONY_HOST_TOOLS_TOKEN`.
  Tracker PATs stay on the host; the HTTP tool API executes Linear GraphQL with
  configured Symphony auth.
  """

  @table :symphony_host_tool_tokens
  @default_ttl_ms 3_600_000

  @doc """
  Mint a short-lived token for one agent turn/session.

  Returns `{url, token}` where url is the tools base URL on the observability server.
  """
  @spec mint(keyword()) :: {:ok, %{url: String.t(), token: String.t()}} | {:error, term()}
  def mint(opts \\ []) do
    ensure_table!()

    case tools_base_url() do
      {:ok, url} ->
        token = Base.url_encode64(:crypto.strong_rand_bytes(24), padding: false)
        ttl = Keyword.get(opts, :ttl_ms, @default_ttl_ms)
        issue_id = Keyword.get(opts, :issue_id)
        expires_at = System.system_time(:millisecond) + ttl

        :ets.insert(@table, {token, %{expires_at: expires_at, issue_id: issue_id}})
        {:ok, %{url: url, token: token}}

      {:error, _} = err ->
        err
    end
  end

  @spec revoke(String.t()) :: :ok
  def revoke(token) when is_binary(token) do
    ensure_table!()
    :ets.delete(@table, token)
    :ok
  end

  @spec authorize(String.t() | nil) :: :ok | {:error, :unauthorized | :expired}
  def authorize(nil), do: {:error, :unauthorized}

  def authorize(token) when is_binary(token) do
    ensure_table!()

    case :ets.lookup(@table, token) do
      [{^token, %{expires_at: exp}}] ->
        if System.system_time(:millisecond) <= exp do
          :ok
        else
          :ets.delete(@table, token)
          {:error, :expired}
        end

      _ ->
        {:error, :unauthorized}
    end
  end

  @doc "Execute a host tool by name after token check."
  @spec execute(String.t(), String.t(), map()) :: {:ok, map()} | {:error, term()}
  def execute(token, tool, arguments) when is_binary(token) and is_binary(tool) and is_map(arguments) do
    with :ok <- authorize(token) do
      binding = SymphonyElixir.Codex.DynamicTool.bind()
      result = SymphonyElixir.Codex.DynamicTool.execute(tool, arguments, binding, [])
      {:ok, result}
    end
  end

  def execute(_, _, _), do: {:error, :invalid_request}

  @spec tools_base_url() :: {:ok, String.t()} | {:error, :server_disabled}
  def tools_base_url do
    port =
      Application.get_env(:symphony_elixir, :server_port_override) ||
        get_in(safe_settings(), [Access.key(:server), Access.key(:port)])

    host = get_in(safe_settings(), [Access.key(:server), Access.key(:host)]) || "127.0.0.1"

    if is_integer(port) and port > 0 do
      {:ok, "http://#{host}:#{port}/api/v1/agent-tools"}
    else
      {:error, :server_disabled}
    end
  end

  @doc "Prompt block injected into Grok turns so the agent uses host tools without PATs."
  @spec agent_instructions(%{url: String.t(), token: String.t()}) :: String.t()
  def agent_instructions(%{url: url, token: token}) do
    """

    ## Host tracker tools (ENFORCED secret isolation)

    You MUST NOT read, print, fetch, or use tracker/vault secrets (LINEAR_API_KEY, Infisical tokens, etc.).
    Those env vars are stripped from your process. Do **not** use Infisical or handling-secrets to obtain them.

    To call Linear GraphQL, use the **host tool proxy** only (PAT stays on the host):

    ```bash
    curl -sS -X POST '#{url}/linear_graphql' \\
      -H 'Authorization: Bearer #{token}' \\
      -H 'Content-Type: application/json' \\
      -d '{"query":"<GRAPHQL>","variables":{}}'
    ```

    List tools: `curl -sS -H 'Authorization: Bearer #{token}' '#{url}'`
    """
  end

  defp ensure_table! do
    case :ets.whereis(@table) do
      :undefined ->
        :ets.new(@table, [:named_table, :public, :set, read_concurrency: true])

      _tid ->
        :ok
    end
  end

  defp safe_settings do
    try do
      SymphonyElixir.Config.settings!()
    rescue
      _ -> %{}
    end
  end
end
