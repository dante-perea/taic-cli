/**
 * Client for taic-daemon `/v1/*` API.
 * Base: NEXT_PUBLIC_TAIC_API or TAIC_API (default http://127.0.0.1:7421).
 */

export const DEFAULT_TAIC_API = "http://127.0.0.1:7421";

export type RunStatus =
  | "queued"
  | "starting"
  | "running"
  | "blocked"
  | "completed"
  | "failed"
  | "cancelled";

export type RunRecord = {
  id: string;
  issueId: string;
  issueIdentifier: string;
  status: RunStatus;
  worktreePath: string | null;
  branch: string | null;
  herdrSession: string | null;
  paneId: string | null;
  agentName: string | null;
  startedAt: string | null;
  endedAt: string | null;
  lastEventAt: string | null;
  turnCount: number;
  errorSummary: string | null;
  linearStateAtClaim: string | null;
  issueTitle: string | null;
  issueUrl: string | null;
};

export type StatusResponse = {
  slots: { used: number; max: number };
  lastPoll: string | null;
  herdrOk: boolean | null;
};

export type DoctorCheck = {
  name: string;
  ok: boolean;
  detail?: string;
};

export type DoctorResponse = {
  ok: boolean;
  checks: DoctorCheck[];
  slots: { used: number; max: number };
  lastPoll: string | null;
  lastPollOk: boolean | null;
  herdrOk: boolean | null;
};

export type RunsResponse = {
  runs: RunRecord[];
};

export function resolveApiBase(
  env: Record<string, string | undefined> = process.env as Record<
    string,
    string | undefined
  >,
): string {
  const raw =
    env.NEXT_PUBLIC_TAIC_API?.trim() ||
    env.TAIC_API?.trim() ||
    "";
  if (raw.length > 0) {
    return raw.replace(/\/+$/, "");
  }
  return DEFAULT_TAIC_API;
}

export class TaicApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = "TaicApiError";
    this.status = status;
    this.body = body;
  }
}

export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export type ApiClientOpts = {
  baseUrl?: string;
  fetch?: FetchLike;
};

export class TaicDashboardApi {
  readonly baseUrl: string;
  private readonly fetchFn: FetchLike;

  constructor(opts: ApiClientOpts = {}) {
    this.baseUrl = (opts.baseUrl ?? resolveApiBase()).replace(/\/+$/, "");
    this.fetchFn =
      opts.fetch ??
      (globalThis.fetch.bind(globalThis) as unknown as FetchLike);
  }

  private async request<T>(method: string, path: string): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.fetchFn(url, {
        method,
        headers: { Accept: "application/json" },
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new TaicApiError(
        `daemon unreachable at ${this.baseUrl}: ${detail}`,
        0,
        detail,
      );
    }

    const text = await res.text();
    let body: unknown = text;
    if (text.length > 0) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        body = text;
      }
    } else {
      body = null;
    }

    if (!res.ok) {
      const msg =
        typeof body === "object" &&
        body !== null &&
        "error" in body &&
        typeof (body as { error: unknown }).error === "string"
          ? (body as { error: string }).error
          : `${method} ${path} failed: HTTP ${res.status}`;
      throw new TaicApiError(msg, res.status, body);
    }

    return body as T;
  }

  status(): Promise<StatusResponse> {
    return this.request<StatusResponse>("GET", "/v1/status");
  }

  doctor(): Promise<DoctorResponse> {
    return this.request<DoctorResponse>("GET", "/v1/doctor");
  }

  listRuns(status?: string): Promise<RunsResponse> {
    const q =
      status !== undefined && status !== ""
        ? `?status=${encodeURIComponent(status)}`
        : "";
    return this.request<RunsResponse>("GET", `/v1/runs${q}`);
  }

  getRun(id: string): Promise<RunRecord> {
    return this.request<RunRecord>(
      "GET",
      `/v1/runs/${encodeURIComponent(id)}`,
    );
  }
}

export function createApiClient(opts: ApiClientOpts = {}): TaicDashboardApi {
  return new TaicDashboardApi(opts);
}
