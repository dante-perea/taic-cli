defmodule SymphonyElixir.Grok.CLI do
  @moduledoc """
  Headless Grok Build CLI client (subscription / OAuth session via `~/.grok/auth.json`).

  Uses `grok -p` with streaming-json. Auth is the same login as `grok --oauth` / device login —
  no API-key env required when the host is already logged into grok.com.

  Feature surface vs Codex app-server:
  - tools: Grok built-in tools (read/edit/shell/…) under `--always-approve`
  - host dynamicTools (linear_graphql, etc.): not on this path; use tracker MCP in `~/.grok`
    or post-run Tracker writes for parity on ticket mutations
  - streaming events mapped to orchestrator-friendly notifications
  """

  require Logger
  alias SymphonyElixir.Config

  @type session :: %{
          workspace: Path.t(),
          worker_host: String.t() | nil,
          backend: :grok,
          model: String.t(),
          reasoning_effort: String.t(),
          command: String.t()
        }

  @spec start_session(Path.t(), keyword()) :: {:ok, session()} | {:error, term()}
  def start_session(workspace, opts \\ []) do
    worker_host = Keyword.get(opts, :worker_host)

    if is_binary(worker_host) do
      {:error, {:grok_remote_workers_unsupported, worker_host}}
    else
      expanded = Path.expand(workspace)

      if File.dir?(expanded) do
        settings = Config.settings!().grok

        {:ok,
         %{
           workspace: expanded,
           worker_host: nil,
           backend: :grok,
           model: settings.model,
           reasoning_effort: settings.reasoning_effort,
           command: settings.command
         }}
      else
        {:error, {:workspace_missing, expanded}}
      end
    end
  end

  @spec run_turn(session(), String.t(), map(), keyword()) :: {:ok, map()} | {:error, term()}
  def run_turn(session, prompt, issue, opts \\ []) when is_binary(prompt) do
    on_message = Keyword.get(opts, :on_message, fn _ -> :ok end)
    max_turns = Keyword.get(opts, :max_turns, Config.settings!().agent.max_turns)
    settings = Config.settings!().grok

    session_id = "grok-#{issue_identifier(issue)}-#{System.unique_integer([:positive])}"

    emit(on_message, :session_started, %{
      session_id: session_id,
      backend: "grok",
      model: session.model,
      reasoning_effort: session.reasoning_effort
    })

    args = build_args(session, prompt, max_turns, settings)
    Logger.info("Starting Grok CLI turn session_id=#{session_id} model=#{session.model} workspace=#{session.workspace}")

    case System.cmd("sh", ["-lc", shell_command(session.command, args)],
           cd: session.workspace,
           stderr_to_stdout: true
         ) do
      {output, 0} ->
        {usage, final_text} = parse_stream(output, on_message)

        emit(on_message, :turn_completed, %{
          session_id: session_id,
          text: final_text,
          usage: usage
        })

        {:ok,
         %{
           result: %{status: :completed, text: final_text, usage: usage},
           session_id: session_id,
           backend: "grok"
         }}

      {output, status} ->
        Logger.error("Grok CLI failed status=#{status} session_id=#{session_id} output=#{String.slice(output, 0, 500)}")

        emit(on_message, :error, %{
          session_id: session_id,
          status: status,
          output: String.slice(output, 0, 2_000)
        })

        if String.contains?(output, "Not logged in") or String.contains?(output, "login") do
          {:error, {:grok_auth_required, "Run `grok --oauth` or device login on the host; subscription session missing."}}
        else
          {:error, {:grok_cli_failed, status, String.slice(output, 0, 1_000)}}
        end
    end
  end

  @spec stop_session(session()) :: :ok
  def stop_session(_session), do: :ok

  defp build_args(session, prompt, max_turns, settings) do
    [
      "-p",
      prompt,
      "--cwd",
      session.workspace,
      "-m",
      session.model,
      "--reasoning-effort",
      session.reasoning_effort,
      "--output-format",
      "streaming-json",
      "--max-turns",
      Integer.to_string(max_turns),
      "--always-approve"
    ]
    |> maybe_append_extra(settings.extra_args)
  end

  defp maybe_append_extra(args, nil), do: args
  defp maybe_append_extra(args, ""), do: args

  defp maybe_append_extra(args, extra) when is_binary(extra) do
    args ++ String.split(extra, ~r/\s+/, trim: true)
  end

  defp maybe_append_extra(args, extra) when is_list(extra), do: args ++ extra

  # Inherit host env (subscription auth in ~/.grok). Strip tracker secrets via shell unset
  # so we never pass a broken :env keyword to System.cmd.
  defp shell_command(command, args) when is_binary(command) and is_list(args) do
    secret_names =
      try do
        SymphonyElixir.Codex.DynamicTool.bind().secret_environment_names
      rescue
        _ -> ["LINEAR_API_KEY", "GITHUB_TOKEN", "JIRA_API_TOKEN", "ASANA_PAT", "GITLAB_PAT"]
      end

    unset =
      secret_names
      |> Enum.filter(&(&1 != "" and is_binary(&1)))
      |> Enum.map_join(" ", &shell_escape/1)

    unset_prefix = if unset == "", do: "", else: "unset #{unset} 2>/dev/null; "

    quoted_args = Enum.map_join(args, " ", &shell_escape/1)
    "#{unset_prefix}exec #{shell_escape(command)} #{quoted_args}"
  end

  defp shell_escape(value) when is_binary(value) do
    "'" <> String.replace(value, "'", "'\"'\"'") <> "'"
  end

  defp parse_stream(output, on_message) when is_binary(output) do
    lines = String.split(output, "\n", trim: true)

    {usage, text_acc} =
      Enum.reduce(lines, {nil, []}, fn line, {usage_acc, text_parts} ->
        case Jason.decode(line) do
          {:ok, %{"type" => "thought", "data" => data}} ->
            emit(on_message, :notification, %{kind: "thought", data: data})
            {usage_acc, text_parts}

          {:ok, %{"type" => "text", "data" => data}} ->
            emit(on_message, :notification, %{kind: "text", data: data})
            {usage_acc, [data | text_parts]}

          {:ok, %{"type" => "tool_use"} = payload} ->
            emit(on_message, :notification, %{kind: "tool_use", data: payload})
            {usage_acc, text_parts}

          {:ok, %{"type" => "tool_result"} = payload} ->
            emit(on_message, :notification, %{kind: "tool_result", data: payload})
            {usage_acc, text_parts}

          {:ok, %{"type" => "end"} = payload} ->
            usage = Map.get(payload, "usage") || Map.get(payload, :usage)
            emit(on_message, :usage, usage || %{})
            {usage || usage_acc, text_parts}

          {:ok, %{"type" => "error", "message" => msg}} ->
            emit(on_message, :error, %{message: msg})
            {usage_acc, text_parts}

          {:ok, other} ->
            emit(on_message, :notification, %{kind: "event", data: other})
            {usage_acc, text_parts}

          {:error, _} ->
            {usage_acc, text_parts}
        end
      end)

    {normalize_usage(usage), text_acc |> Enum.reverse() |> IO.iodata_to_binary()}
  end

  defp normalize_usage(nil), do: %{}

  defp normalize_usage(usage) when is_map(usage) do
    %{
      input_tokens: usage["input_tokens"] || usage[:input_tokens] || 0,
      output_tokens: usage["output_tokens"] || usage[:output_tokens] || 0,
      total_tokens: usage["total_tokens"] || usage[:total_tokens] || 0
    }
  end

  defp emit(on_message, kind, payload) when is_function(on_message, 1) do
    on_message.({:agent_event, kind, payload})
    :ok
  rescue
    _ -> :ok
  end

  defp issue_identifier(%{identifier: id}) when is_binary(id), do: id
  defp issue_identifier(%{"identifier" => id}) when is_binary(id), do: id
  defp issue_identifier(%{id: id}) when is_binary(id), do: id
  defp issue_identifier(_), do: "unknown"
end
