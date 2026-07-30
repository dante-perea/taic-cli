/**
 * Thin HTTP client for taic-daemon `/v1/*` API.
 * Base URL from env `TAIC_API` (default http://127.0.0.1:7421).
 */

export const DEFAULT_TAIC_API = "http://127.0.0.1:7421";

export function resolveApiBase(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.TAIC_API?.trim();
  if (raw && raw.length > 0) {
    return raw.replace(/\/+$/, "");
  }
  return DEFAULT_TAIC_API;
}

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export class TaicApiError extends Error {
  readonly status: number;
  readonly body: JsonValue | string;

  constructor(message: string, status: number, body: JsonValue | string) {
    super(message);
    this.name = "TaicApiError";
    this.status = status;
    this.body = body;
  }
}

export type TaicApiClientOpts = {
  baseUrl?: string;
  /** Inject for tests. Defaults to global fetch. */
  fetch?: typeof fetch;
};

export class TaicApiClient {
  readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: TaicApiClientOpts = {}) {
    this.baseUrl = (opts.baseUrl ?? resolveApiBase()).replace(/\/+$/, "");
    this.fetchFn = opts.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async request(
    method: string,
    path: string,
  ): Promise<JsonValue> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    let res: Response;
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
    let body: JsonValue | string = text;
    if (text.length > 0) {
      try {
        body = JSON.parse(text) as JsonValue;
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

    return body as JsonValue;
  }

  health(): Promise<JsonValue> {
    return this.request("GET", "/v1/health");
  }

  status(): Promise<JsonValue> {
    return this.request("GET", "/v1/status");
  }

  doctor(): Promise<JsonValue> {
    return this.request("GET", "/v1/doctor");
  }

  listRuns(status?: string): Promise<JsonValue> {
    const q =
      status !== undefined && status !== ""
        ? `?status=${encodeURIComponent(status)}`
        : "";
    return this.request("GET", `/v1/runs${q}`);
  }

  getRun(id: string): Promise<JsonValue> {
    return this.request("GET", `/v1/runs/${encodeURIComponent(id)}`);
  }

  cancelRun(id: string): Promise<JsonValue> {
    return this.request("POST", `/v1/runs/${encodeURIComponent(id)}/cancel`);
  }
}

export function createApiClient(
  opts: TaicApiClientOpts = {},
): TaicApiClient {
  return new TaicApiClient(opts);
}
