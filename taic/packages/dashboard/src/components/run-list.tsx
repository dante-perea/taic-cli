import Link from "next/link";
import type { RunRecord } from "@/lib/api";
import { displayTitle } from "@/lib/runs";

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${status}`}>{status}</span>;
}

export function RunList({
  runs,
  empty = "None",
}: {
  runs: RunRecord[];
  empty?: string;
}) {
  if (runs.length === 0) {
    return <p className="empty">{empty}</p>;
  }
  return (
    <ul className="list">
      {runs.map((run) => (
        <li key={run.id}>
          <div>
            <Link href={`/runs/${encodeURIComponent(run.id)}`} className="title">
              {displayTitle(run)}
            </Link>
            <div className="meta">
              {run.id}
              {run.agentName ? ` · ${run.agentName}` : ""}
              {run.branch ? ` · ${run.branch}` : ""}
            </div>
          </div>
          <StatusBadge status={run.status} />
        </li>
      ))}
    </ul>
  );
}
