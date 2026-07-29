defmodule SymphonyElixirWeb.AgentToolsController do
  @moduledoc """
  Localhost host-tool API for agent children (Grok path).

  Auth: ephemeral `SYMPHONY_HOST_TOOLS_TOKEN` — never the Linear PAT.
  """

  use Phoenix.Controller, formats: [:json]

  alias SymphonyElixir.HostTools

  def index(conn, _params) do
    case HostTools.authorize(bearer_token(conn)) do
      :ok ->
        json(conn, %{
          tools: [
            %{
              name: "linear_graphql",
              method: "POST",
              path: "/api/v1/agent-tools/linear_graphql",
              body: %{query: "string (required)", variables: "object (optional)"}
            }
          ],
          policy:
            "Tracker PATs are host-only. Agents must not load LINEAR_API_KEY from Infisical or env."
        })

      {:error, reason} ->
        unauthorized(conn, reason)
    end
  end

  def linear_graphql(conn, params) do
    token = bearer_token(conn)

    case HostTools.authorize(token) do
      :ok ->
        arguments = %{
          "query" => Map.get(params, "query") || Map.get(params, :query),
          "variables" => Map.get(params, "variables") || Map.get(params, :variables)
        }

        case HostTools.execute(token, "linear_graphql", arguments) do
          {:ok, result} ->
            json(conn, result)

          {:error, reason} ->
            conn |> put_status(:bad_request) |> json(%{error: inspect(reason)})
        end

      {:error, reason} ->
        unauthorized(conn, reason)
    end
  end

  def method_not_allowed(conn, _params) do
    conn |> put_status(:method_not_allowed) |> json(%{error: "method_not_allowed"})
  end

  defp unauthorized(conn, reason) do
    conn
    |> put_status(:unauthorized)
    |> json(%{error: to_string(reason)})
  end

  defp bearer_token(conn) do
    case get_req_header(conn, "authorization") do
      ["Bearer " <> token] -> String.trim(token)
      ["bearer " <> token] -> String.trim(token)
      _ -> nil
    end
  end
end
