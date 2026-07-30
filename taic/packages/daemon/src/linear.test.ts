import { afterEach, describe, expect, it, vi } from "vitest";
import { createLinearClient } from "./linear.js";

const API_KEY = "lin_api_test_secret_do_not_log";
const PROJECT_SLUG = "taic-daemon";

type FetchCall = {
  url: string;
  init: RequestInit;
  body: { query?: string; variables?: Record<string, unknown> };
};

function parseBody(init?: RequestInit): FetchCall["body"] {
  if (!init?.body || typeof init.body !== "string") return {};
  return JSON.parse(init.body) as FetchCall["body"];
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("createLinearClient", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("maps GraphQL issues payload to IssueNode with blockedBy ids", async () => {
    const calls: FetchCall[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = parseBody(init);
      calls.push({ url, init: init ?? {}, body });
      return jsonResponse({
        data: {
          issues: {
            nodes: [
              {
                id: "issue-a",
                identifier: "TAIC-1",
                state: { name: "Todo" },
                inverseRelations: { nodes: [] },
              },
              {
                id: "issue-b",
                identifier: "TAIC-2",
                state: { name: "Todo" },
                inverseRelations: {
                  nodes: [
                    { type: "blocks", issue: { id: "issue-a" } },
                  ],
                },
              },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    }) as typeof fetch;

    const client = createLinearClient({
      apiKey: API_KEY,
      projectSlug: PROJECT_SLUG,
    });
    const issues = await client.fetchProjectIssues();

    expect(issues).toEqual([
      { id: "issue-a", identifier: "TAIC-1", state: "Todo", blockedBy: [] },
      {
        id: "issue-b",
        identifier: "TAIC-2",
        state: "Todo",
        blockedBy: ["issue-a"],
      },
    ]);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.linear.app/graphql");
    expect(calls[0]!.init.headers).toMatchObject({
      Authorization: API_KEY,
      "Content-Type": "application/json",
    });
    expect(calls[0]!.body.variables).toMatchObject({
      projectSlug: PROJECT_SLUG,
    });
    expect(String(calls[0]!.body.query)).toMatch(/inverseRelations/i);
  });

  it("paginates until hasNextPage is false", async () => {
    let page = 0;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      page += 1;
      const body = parseBody(init);
      if (page === 1) {
        expect(body.variables?.after).toBeNull();
        return jsonResponse({
          data: {
            issues: {
              nodes: [
                {
                  id: "p1",
                  identifier: "TAIC-1",
                  state: { name: "Todo" },
                  inverseRelations: { nodes: [] },
                },
              ],
              pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
            },
          },
        });
      }
      expect(body.variables?.after).toBe("cursor-1");
      return jsonResponse({
        data: {
          issues: {
            nodes: [
              {
                id: "p2",
                identifier: "TAIC-2",
                state: { name: "In Progress" },
                inverseRelations: {
                  nodes: [{ type: "blocks", issue: { id: "p1" } }],
                },
              },
            ],
            pageInfo: { hasNextPage: false, endCursor: "cursor-2" },
          },
        },
      });
    }) as typeof fetch;

    const client = createLinearClient({
      apiKey: API_KEY,
      projectSlug: PROJECT_SLUG,
    });
    const issues = await client.fetchProjectIssues();
    expect(issues.map((i) => i.id)).toEqual(["p1", "p2"]);
    expect(issues[1]!.blockedBy).toEqual(["p1"]);
    expect(page).toBe(2);
  });

  it("setIssueState posts issueUpdate mutation", async () => {
    const calls: FetchCall[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        init: init ?? {},
        body: parseBody(init),
      });
      return jsonResponse({
        data: { issueUpdate: { success: true } },
      });
    }) as typeof fetch;

    const client = createLinearClient({
      apiKey: API_KEY,
      projectSlug: PROJECT_SLUG,
    });
    await client.setIssueState("issue-b", "state-in-progress");

    expect(calls).toHaveLength(1);
    expect(String(calls[0]!.body.query)).toMatch(/issueUpdate/);
    expect(calls[0]!.body.variables).toEqual({
      id: "issue-b",
      stateId: "state-in-progress",
    });
  });

  it("resolveStateId maps workflow state name via team states query", async () => {
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = parseBody(init);
      expect(String(body.query)).toMatch(/states/i);
      return jsonResponse({
        data: {
          projects: {
            nodes: [
              {
                teams: {
                  nodes: [
                    {
                      states: {
                        nodes: [
                          { id: "st-todo", name: "Todo" },
                          { id: "st-progress", name: "In Progress" },
                          { id: "st-done", name: "Done" },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      });
    }) as typeof fetch;

    const client = createLinearClient({
      apiKey: API_KEY,
      projectSlug: PROJECT_SLUG,
    });
    await expect(client.resolveStateId("In Progress")).resolves.toBe(
      "st-progress",
    );
    await expect(client.resolveStateId("todo")).resolves.toBe("st-todo");
  });

  it("throws on GraphQL errors without including apiKey in message", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        errors: [{ message: "Authentication required" }],
      }),
    ) as typeof fetch;

    const client = createLinearClient({
      apiKey: API_KEY,
      projectSlug: PROJECT_SLUG,
    });

    let err: unknown;
    try {
      await client.fetchProjectIssues();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message).toMatch(/Authentication required|GraphQL/i);
    expect(message).not.toContain(API_KEY);
  });

  it("accepts injectable fetch (does not require global)", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        data: {
          issues: {
            nodes: [
              {
                id: "x",
                identifier: "TAIC-9",
                state: { name: "Done" },
                blockedBy: { nodes: [] },
              },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      }),
    ) as typeof fetch;

    const client = createLinearClient({
      apiKey: API_KEY,
      projectSlug: PROJECT_SLUG,
      fetch: fetchImpl,
    });
    const issues = await client.fetchProjectIssues();
    expect(issues).toEqual([
      { id: "x", identifier: "TAIC-9", state: "Done", blockedBy: [] },
    ]);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
