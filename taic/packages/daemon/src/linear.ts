/**
 * Linear GraphQL client for taic-daemon (poll + claim).
 * Host-only: apiKey must never be logged or forwarded to workers.
 */
import type { IssueNode } from "./scheduler.js";

const DEFAULT_ENDPOINT = "https://api.linear.app/graphql";
const PAGE_SIZE = 50;

export type LinearClientOpts = {
  apiKey: string;
  projectSlug: string;
  /** Injectable for tests; defaults to global fetch. */
  fetch?: typeof globalThis.fetch;
  endpoint?: string;
};

export type LinearClient = {
  /** Poll project issues (paginated) → IssueNode with blockedBy ids. */
  fetchProjectIssues(): Promise<IssueNode[]>;
  /** Claim / transition: set workflow state by Linear state UUID. */
  setIssueState(issueId: string, stateId: string): Promise<void>;
  /**
   * Resolve a team workflow state name (case-insensitive) to state id.
   * Uses project → teams → states query; caches per client instance.
   */
  resolveStateId(stateName: string): Promise<string>;
};

type GqlError = { message?: string };

type IssuesPage = {
  nodes: RawIssue[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
};

type RawIssue = {
  id?: unknown;
  identifier?: unknown;
  title?: unknown;
  description?: unknown;
  state?: { name?: unknown } | null;
  /**
   * Inverse relations: when type is "blocks", `issue` is the blocker
   * (Linear has no `blockedBy` field on Issue — use inverseRelations).
   */
  inverseRelations?: {
    nodes?: Array<{
      type?: unknown;
      issue?: { id?: unknown } | null;
    } | null> | null;
  } | null;
};

type StateNode = { id?: unknown; name?: unknown };

const POLL_QUERY = `
query TaicLinearPoll($projectSlug: String!, $first: Int!, $after: String) {
  issues(
    filter: { project: { slugId: { eq: $projectSlug } } }
    first: $first
    after: $after
  ) {
    nodes {
      id
      identifier
      title
      description
      state { name }
      inverseRelations {
        nodes {
          type
          issue { id }
        }
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}
`.trim();

const SET_STATE_MUTATION = `
mutation TaicLinearSetState($id: String!, $stateId: String!) {
  issueUpdate(id: $id, input: { stateId: $stateId }) {
    success
  }
}
`.trim();

const TEAM_STATES_QUERY = `
query TaicLinearTeamStates($projectSlug: String!) {
  projects(filter: { slugId: { eq: $projectSlug } }, first: 1) {
    nodes {
      teams {
        nodes {
          states {
            nodes {
              id
              name
            }
          }
        }
      }
    }
  }
}
`.trim();

export function createLinearClient(opts: LinearClientOpts): LinearClient {
  const apiKey = opts.apiKey;
  const projectSlug = opts.projectSlug;
  const endpoint = opts.endpoint ?? DEFAULT_ENDPOINT;
  const fetchFn = opts.fetch ?? globalThis.fetch.bind(globalThis);

  if (!apiKey || typeof apiKey !== "string") {
    throw new Error("Linear apiKey is required");
  }
  if (!projectSlug || typeof projectSlug !== "string") {
    throw new Error("Linear projectSlug is required");
  }

  let stateCache: Map<string, string> | null = null;

  async function graphql<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });

    let body: {
      data?: T;
      errors?: GqlError[];
    };
    try {
      body = (await res.json()) as { data?: T; errors?: GqlError[] };
    } catch {
      throw new Error(
        `Linear GraphQL: invalid JSON response (HTTP ${res.status})`,
      );
    }

    if (!res.ok) {
      const gqlMsg = body.errors?.[0]?.message;
      throw new Error(
        gqlMsg
          ? `Linear GraphQL HTTP ${res.status}: ${gqlMsg}`
          : `Linear GraphQL HTTP ${res.status}`,
      );
    }

    if (body.errors?.length) {
      const msg = body.errors
        .map((e) => e.message ?? "unknown error")
        .join("; ");
      throw new Error(`Linear GraphQL errors: ${msg}`);
    }

    if (body.data === undefined || body.data === null) {
      throw new Error("Linear GraphQL: missing data");
    }

    return body.data;
  }

  async function fetchProjectIssues(): Promise<IssueNode[]> {
    const all: IssueNode[] = [];
    let after: string | null = null;

    for (;;) {
      const data = await graphql<{ issues: IssuesPage }>(POLL_QUERY, {
        projectSlug,
        first: PAGE_SIZE,
        after,
      });

      const page = data.issues;
      if (!page || !Array.isArray(page.nodes)) {
        throw new Error("Linear GraphQL: unexpected issues payload");
      }

      for (const raw of page.nodes) {
        const mapped = mapIssue(raw);
        if (mapped) all.push(mapped);
      }

      const hasNext = page.pageInfo?.hasNextPage === true;
      const cursor = page.pageInfo?.endCursor;
      if (!hasNext) break;
      if (typeof cursor !== "string" || cursor.length === 0) {
        throw new Error("Linear GraphQL: hasNextPage without endCursor");
      }
      after = cursor;
    }

    return all;
  }

  async function setIssueState(
    issueId: string,
    stateId: string,
  ): Promise<void> {
    if (!issueId) throw new Error("issueId is required");
    if (!stateId) throw new Error("stateId is required");

    const data = await graphql<{
      issueUpdate?: { success?: boolean };
    }>(SET_STATE_MUTATION, { id: issueId, stateId });

    if (data.issueUpdate?.success !== true) {
      throw new Error("Linear issueUpdate did not report success");
    }
  }

  async function loadStateMap(): Promise<Map<string, string>> {
    if (stateCache) return stateCache;

    const data = await graphql<{
      projects?: {
        nodes?: Array<{
          teams?: {
            nodes?: Array<{
              states?: { nodes?: StateNode[] | null } | null;
            } | null> | null;
          } | null;
        } | null> | null;
      };
    }>(TEAM_STATES_QUERY, { projectSlug });

    const map = new Map<string, string>();
    const projectNodes = data.projects?.nodes ?? [];
    for (const project of projectNodes) {
      for (const team of project?.teams?.nodes ?? []) {
        for (const st of team?.states?.nodes ?? []) {
          if (
            typeof st?.id === "string" &&
            typeof st?.name === "string" &&
            st.name.trim() !== ""
          ) {
            map.set(normalizeStateName(st.name), st.id);
          }
        }
      }
    }

    if (map.size === 0) {
      throw new Error(
        `Linear: no workflow states found for project slug ${projectSlug}`,
      );
    }

    stateCache = map;
    return map;
  }

  async function resolveStateId(stateName: string): Promise<string> {
    if (!stateName || typeof stateName !== "string") {
      throw new Error("stateName is required");
    }
    const map = await loadStateMap();
    const id = map.get(normalizeStateName(stateName));
    if (!id) {
      throw new Error(`Linear: unknown workflow state "${stateName}"`);
    }
    return id;
  }

  return {
    fetchProjectIssues,
    setIssueState,
    resolveStateId,
  };
}

function normalizeStateName(name: string): string {
  return name.trim().toLowerCase();
}

function mapIssue(raw: RawIssue): IssueNode | null {
  const id = raw?.id;
  const identifier = raw?.identifier;
  const stateName = raw?.state?.name;
  if (
    typeof id !== "string" ||
    id === "" ||
    typeof identifier !== "string" ||
    identifier === "" ||
    typeof stateName !== "string" ||
    stateName === ""
  ) {
    return null;
  }

  const blockedBy: string[] = [];
  // type "blocks" on inverseRelations ⇒ related source issue blocks this one
  const nodes = raw.inverseRelations?.nodes;
  if (Array.isArray(nodes)) {
    for (const n of nodes) {
      if (!n) continue;
      const relType = typeof n.type === "string" ? n.type.toLowerCase() : "";
      if (relType !== "blocks") continue;
      const blockerId = n.issue?.id;
      if (typeof blockerId === "string" && blockerId !== "") {
        blockedBy.push(blockerId);
      }
    }
  }

  const title = typeof raw.title === "string" ? raw.title : undefined;
  const description =
    typeof raw.description === "string" || raw.description === null
      ? (raw.description as string | null)
      : undefined;

  return {
    id,
    identifier,
    state: stateName,
    blockedBy,
    title,
    description,
  };
}
