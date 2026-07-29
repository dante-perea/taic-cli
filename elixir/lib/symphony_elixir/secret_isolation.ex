defmodule SymphonyElixir.SecretIsolation do
  @moduledoc """
  Hard secret isolation for coding-agent children.

  Tracker PATs and vault credentials must never appear in agent process env.
  Host-side tools (Codex dynamicTools, Grok host tool HTTP API) hold secrets instead.
  """

  @tracker_and_vault_env ~w(
    LINEAR_API_KEY
    GITHUB_TOKEN
    GH_TOKEN
    JIRA_API_TOKEN
    JIRA_EMAIL
    JIRA_BASE_URL
    ASANA_PAT
    GITLAB_PAT
    GITLAB_TOKEN
    INFISICAL_TOKEN
    INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET
    INFISICAL_CLIENT_SECRET
    INFISICAL_CLIENT_ID
    VERCEL_TOKEN
    OPENAI_API_KEY
    ANTHROPIC_API_KEY
    ANTHROPIC_TOKEN
  )

  @doc "Env var names that must never be present in agent child processes."
  @spec forbidden_env_names() :: [String.t()]
  def forbidden_env_names do
    adapter_names =
      try do
        SymphonyElixir.Codex.DynamicTool.bind().secret_environment_names
      rescue
        _ -> []
      end

    (@tracker_and_vault_env ++ List.wrap(adapter_names))
    |> Enum.filter(&(is_binary(&1) and &1 != ""))
    |> Enum.uniq()
  end

  @doc "Shell fragment: `unset VAR1 VAR2 … 2>/dev/null; `"
  @spec unset_shell_prefix() :: String.t()
  def unset_shell_prefix do
    names = forbidden_env_names()

    if names == [] do
      ""
    else
      "unset " <> Enum.join(names, " ") <> " 2>/dev/null; "
    end
  end

  @doc "Drop forbidden keys from an env map/list of {k,v}."
  @spec strip_env(map() | [{term(), term()}]) :: map() | [{term(), term()}]
  def strip_env(env) when is_map(env) do
    Map.drop(env, forbidden_env_names())
  end

  def strip_env(env) when is_list(env) do
    forbidden = MapSet.new(forbidden_env_names())

    Enum.reject(env, fn
      {k, _} when is_binary(k) -> MapSet.member?(forbidden, k)
      {k, _} when is_list(k) -> MapSet.member?(forbidden, List.to_string(k))
      _ -> false
    end)
  end
end
