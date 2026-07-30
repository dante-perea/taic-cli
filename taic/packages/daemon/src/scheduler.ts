/** Linear issue node for blocked-by DAG eligibility. */
export type IssueNode = {
  id: string;
  identifier: string;
  state: string;
  /** Issue ids that must be Done before this node is eligible. */
  blockedBy: string[];
  /** Optional fields for agent prompts (from Linear poll). */
  title?: string;
  description?: string | null;
};

export type ReadyOpts = {
  activeStates: string[];
  doneStates: string[];
};

/**
 * Ready-set: issues in `activeStates` whose every blockedBy is in `doneStates`,
 * not already active locally, and not a member of a dependency cycle.
 */
export function findReady(
  issues: IssueNode[],
  activeIssueIds: Set<string>,
  opts: ReadyOpts,
): IssueNode[] {
  const byId = new Map(issues.map((i) => [i.id, i]));
  const activeStateSet = new Set(opts.activeStates);
  const doneStateSet = new Set(opts.doneStates);
  const cycleMemberIds = membersOfCycles(findCycles(issues));

  return issues.filter((issue) => {
    if (!activeStateSet.has(issue.state)) return false;
    if (activeIssueIds.has(issue.id)) return false;
    if (cycleMemberIds.has(issue.id)) return false;
    return issue.blockedBy.every((blockerId) => {
      const blocker = byId.get(blockerId);
      if (!blocker) return false;
      return doneStateSet.has(blocker.state);
    });
  });
}

/**
 * Find simple cycles in the blocked-by graph.
 * Edge A → B means A is blocked by B (A depends on B).
 * Returns cycles as arrays of issue ids (each cycle once; order is discovery order).
 */
export function findCycles(issues: IssueNode[]): string[][] {
  const byId = new Map(issues.map((i) => [i.id, i]));
  const ids = issues.map((i) => i.id);

  // Only consider edges to nodes present in the input set.
  const adj = new Map<string, string[]>();
  for (const issue of issues) {
    adj.set(
      issue.id,
      issue.blockedBy.filter((id) => byId.has(id)),
    );
  }

  const cycles: string[][] = [];
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  let dfsIndex = 0;

  // Tarjan SCCs; any SCC with size > 1 or a self-loop is a cycle.
  function strongConnect(v: string): void {
    index.set(v, dfsIndex);
    lowlink.set(v, dfsIndex);
    dfsIndex += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!index.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, index.get(w)!));
      }
    }

    if (lowlink.get(v) === index.get(v)) {
      const scc: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);

      const hasSelfLoop =
        scc.length === 1 && (adj.get(scc[0]) ?? []).includes(scc[0]);
      if (scc.length > 1 || hasSelfLoop) {
        cycles.push(scc);
      }
    }
  }

  for (const id of ids) {
    if (!index.has(id)) strongConnect(id);
  }

  return cycles;
}

function membersOfCycles(cycles: string[][]): Set<string> {
  const members = new Set<string>();
  for (const cycle of cycles) {
    for (const id of cycle) members.add(id);
  }
  return members;
}
