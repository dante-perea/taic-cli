/**
 * HTTP server factory for taic-daemon API.
 * Binds localhost TCP (or caller-chosen listen args).
 */
import http, { type Server } from "node:http";
import { createApiHandler, type DaemonApiDeps } from "./api.js";

export type { DaemonApiDeps } from "./api.js";

export type CreateDaemonServerOptions = DaemonApiDeps & {
  /** Optional request logger (method + url). */
  onRequest?: (method: string, url: string) => void;
};

/**
 * Create an HTTP server that serves `/v1/*` from the given deps.
 * Caller must `server.listen(...)`.
 */
export function createDaemonServer(opts: CreateDaemonServerOptions): Server {
  const { onRequest, ...deps } = opts;
  const handler = createApiHandler(deps);
  return http.createServer((req, res) => {
    if (onRequest) {
      onRequest(req.method ?? "GET", req.url ?? "/");
    }
    handler(req, res);
  });
}

export type ListenOptions = {
  host?: string;
  port?: number;
};

/**
 * Create and listen on host:port (defaults 127.0.0.1:7421).
 * Returns server + resolved base URL.
 */
export async function startDaemonServer(
  deps: CreateDaemonServerOptions,
  listen: ListenOptions = {},
): Promise<{ server: Server; baseUrl: string }> {
  const host = listen.host ?? "127.0.0.1";
  const port = listen.port ?? 7421;
  const server = createDaemonServer(deps);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const addr = server.address();
  const resolvedPort =
    addr && typeof addr === "object" ? addr.port : port;
  const baseUrl = `http://${host}:${resolvedPort}`;
  return { server, baseUrl };
}
