import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TAIC_API,
  TaicApiError,
  createApiClient,
  resolveApiBase,
  type RunRecord,
  type StatusResponse,
} from "./api";
import {
  autonomyCount,
  partitionRuns,
  summaryLine,
  displayTitle,
} from "./runs";

const sampleRun = (over: Partial<RunRecord> = {}): RunRecord => ({
  id: "run-1",
  issueId: "iss-1",
  issueIdentifier: "TAI-1",
  status: "running",
  worktreePath: null,
  branch: null,
  herdrSession: null,
  paneId: null,
  agentName: null,
  startedAt: "2026-07-30T12:00:00.000Z",
  endedAt: null,
  lastEventAt: "2026-07-30T12:05:00.000Z",
  turnCount: 1,
  errorSummary: null,
  linearStateAtClaim: null,
  issueTitle: "Ship dashboard",
  issueUrl: "https://linear.app/x/issue/TAI-1",
  ...over,
});

function mockFetch(handlers: Record<string, { status?: number; body: unknown }>) {
  return vi.fn(async (url: string) => {
    const path = url.replace(/^https?:\/\/[^/]+/, "");
    const hit = handlers[path];
    if (!hit) {
      return {
        ok: false,
        status: 404,
        text: async () => JSON.stringify({ error: `no mock for ${path}` }),
      };
    }
    const status = hit.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(hit.body),
    };
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolveApiBase", () => {
  it("defaults to 127.0.0.1:7421", () => {
    expect(resolveApiBase({})).toBe(DEFAULT_TAIC_API);
  });

  it("prefers NEXT_PUBLIC_TAIC_API over TAIC_API", () => {
    expect(
      resolveApiBase({
        NEXT_PUBLIC_TAIC_API: "http://public:1",
        TAIC_API: "http://server:2",
      }),
    ).toBe("http://public:1");
  });

  it("uses TAIC_API when public unset", () => {
    expect(resolveApiBase({ TAIC_API: "http://daemon:7421/" })).toBe(
      "http://daemon:7421",
    );
  });
});

describe("TaicDashboardApi (mock fetch)", () => {
  it("GET /v1/status", async () => {
    const statusBody: StatusResponse = {
      slots: { used: 2, max: 5 },
      lastPoll: "2026-07-30T12:00:00.000Z",
      herdrOk: true,
    };
    const fetchFn = mockFetch({ "/v1/status": { body: statusBody } });
    const client = createApiClient({
      baseUrl: "http://127.0.0.1:7421",
      fetch: fetchFn,
    });
    const body = await client.status();
    expect(body).toEqual(statusBody);
    expect(fetchFn).toHaveBeenCalledWith(
      "http://127.0.0.1:7421/v1/status",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("GET /v1/runs returns runs list", async () => {
    const runs = [sampleRun(), sampleRun({ id: "run-2", status: "failed" })];
    const fetchFn = mockFetch({ "/v1/runs": { body: { runs } } });
    const client = createApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: fetchFn,
    });
    const body = await client.listRuns();
    expect(body.runs).toHaveLength(2);
    expect(body.runs[0]?.id).toBe("run-1");
  });

  it("GET /v1/runs/:id", async () => {
    const run = sampleRun({ id: "run-42" });
    const fetchFn = mockFetch({
      "/v1/runs/run-42": { body: run },
    });
    const client = createApiClient({
      baseUrl: "http://x",
      fetch: fetchFn,
    });
    const body = await client.getRun("run-42");
    expect(body.id).toBe("run-42");
  });

  it("GET /v1/doctor", async () => {
    const doctor = {
      ok: true,
      checks: [{ name: "sqlite", ok: true, detail: "open" }],
      slots: { used: 0, max: 5 },
      lastPoll: null,
      lastPollOk: null,
      herdrOk: true,
    };
    const fetchFn = mockFetch({ "/v1/doctor": { body: doctor } });
    const client = createApiClient({ baseUrl: "http://x", fetch: fetchFn });
    const body = await client.doctor();
    expect(body.ok).toBe(true);
    expect(body.checks[0]?.name).toBe("sqlite");
  });

  it("throws TaicApiError on HTTP error", async () => {
    const fetchFn = mockFetch({
      "/v1/runs/missing": {
        status: 404,
        body: { error: "run not found: missing" },
      },
    });
    const client = createApiClient({ baseUrl: "http://x", fetch: fetchFn });
    await expect(client.getRun("missing")).rejects.toBeInstanceOf(TaicApiError);
  });

  it("throws when fetch fails (daemon down)", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const client = createApiClient({ baseUrl: "http://x", fetch: fetchFn });
    await expect(client.status()).rejects.toThrow(/daemon unreachable/);
  });
});

describe("partitionRuns", () => {
  it("splits running / completed / needs you", () => {
    const sections = partitionRuns([
      sampleRun({ id: "a", status: "running" }),
      sampleRun({ id: "b", status: "queued" }),
      sampleRun({ id: "c", status: "completed", endedAt: "2026-07-30T11:00:00Z" }),
      sampleRun({ id: "d", status: "failed" }),
      sampleRun({ id: "e", status: "blocked" }),
      sampleRun({ id: "f", status: "cancelled" }),
    ]);
    expect(sections.runningNow.map((r) => r.id)).toEqual(
      expect.arrayContaining(["a", "b"]),
    );
    expect(sections.needsYou.map((r) => r.id)).toEqual(
      expect.arrayContaining(["d", "e"]),
    );
    expect(sections.recentlyCompleted.map((r) => r.id)).toEqual(
      expect.arrayContaining(["c", "f"]),
    );
  });
});

describe("autonomy + summary", () => {
  it("autonomyCount uses slots.used", () => {
    expect(autonomyCount({ used: 3, max: 5 })).toBe(3);
  });

  it("summaryLine is scannable", () => {
    const line = summaryLine({
      slots: { used: 1, max: 5 },
      herdrOk: true,
      lastPoll: "2026-07-30T12:00:00.000Z",
      needsYouCount: 2,
    });
    expect(line).toContain("1/5 slots");
    expect(line).toContain("herdr ok");
    expect(line).toContain("2 need");
  });

  it("displayTitle prefers issue title", () => {
    expect(displayTitle(sampleRun())).toBe("TAI-1: Ship dashboard");
    expect(
      displayTitle(sampleRun({ issueTitle: null })),
    ).toBe("TAI-1");
  });
});
