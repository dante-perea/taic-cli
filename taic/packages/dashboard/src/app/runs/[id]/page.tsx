import Link from "next/link";
import type { ReactNode } from "react";
import { Nav } from "@/components/nav";
import { ErrorBox } from "@/components/error-box";
import { StatusBadge } from "@/components/run-list";
import { createApiClient, TaicApiError, type RunRecord } from "@/lib/api";
import { displayTitle } from "@/lib/runs";

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ id: string }>;
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{children}</td>
    </tr>
  );
}

export default async function RunDetailPage({ params }: PageProps) {
  const { id } = await params;
  let error: string | null = null;
  let run: RunRecord | null = null;

  try {
    const api = createApiClient();
    run = await api.getRun(id);
  } catch (err) {
    error =
      err instanceof TaicApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : String(err);
  }

  return (
    <>
      <Nav active="runs" />
      <main>
        <p className="muted" style={{ marginTop: 0 }}>
          <Link href="/runs">← Runs</Link>
        </p>
        <h1>{run ? displayTitle(run) : `Run ${id}`}</h1>

        {error ? <ErrorBox message={error} /> : null}

        {run ? (
          <>
            <p style={{ marginTop: 0 }}>
              <StatusBadge status={run.status} />
            </p>
            <div className="card">
              <table className="table">
                <tbody>
                  <Row label="id">
                    <span className="mono">{run.id}</span>
                  </Row>
                  <Row label="issue">
                    {run.issueUrl ? (
                      <a href={run.issueUrl} target="_blank" rel="noreferrer">
                        {run.issueIdentifier}
                      </a>
                    ) : (
                      run.issueIdentifier
                    )}
                  </Row>
                  <Row label="issue id">
                    <span className="mono">{run.issueId}</span>
                  </Row>
                  <Row label="agent">{run.agentName ?? "—"}</Row>
                  <Row label="branch">
                    <span className="mono">{run.branch ?? "—"}</span>
                  </Row>
                  <Row label="worktree">
                    <span className="mono">{run.worktreePath ?? "—"}</span>
                  </Row>
                  <Row label="herdr session">
                    <span className="mono">{run.herdrSession ?? "—"}</span>
                  </Row>
                  <Row label="pane">
                    <span className="mono">{run.paneId ?? "—"}</span>
                  </Row>
                  <Row label="started">{run.startedAt ?? "—"}</Row>
                  <Row label="ended">{run.endedAt ?? "—"}</Row>
                  <Row label="last event">{run.lastEventAt ?? "—"}</Row>
                  <Row label="turns">{run.turnCount}</Row>
                  <Row label="error">{run.errorSummary ?? "—"}</Row>
                </tbody>
              </table>
            </div>
            {run.herdrSession ? (
              <p className="muted" style={{ marginTop: "1rem" }}>
                Attach hint:{" "}
                <code className="mono">
                  herdr attach {run.herdrSession}
                  {run.paneId ? ` (pane ${run.paneId})` : ""}
                </code>
              </p>
            ) : null}
          </>
        ) : null}
      </main>
    </>
  );
}
