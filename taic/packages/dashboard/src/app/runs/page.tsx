import { Nav } from "@/components/nav";
import { ErrorBox } from "@/components/error-box";
import { RunList } from "@/components/run-list";
import { createApiClient, TaicApiError } from "@/lib/api";
import { partitionRuns } from "@/lib/runs";

export const dynamic = "force-dynamic";

export default async function RunsPage() {
  let error: string | null = null;
  let sections = partitionRuns([]);

  try {
    const api = createApiClient();
    const body = await api.listRuns();
    sections = partitionRuns(body.runs ?? []);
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
        <h1>Runs</h1>
        <p className="summary muted">
          Right now · recently completed · needs you
        </p>

        {error ? <ErrorBox message={error} /> : null}

        <h2>
          Right now{" "}
          <span className="section-count">({sections.runningNow.length})</span>
        </h2>
        <RunList runs={sections.runningNow} empty="No runs in progress" />

        <h2>
          Needs you{" "}
          <span className="section-count">({sections.needsYou.length})</span>
        </h2>
        <RunList
          runs={sections.needsYou}
          empty="No blocked or failed runs"
        />

        <h2>
          Recently completed{" "}
          <span className="section-count">
            ({sections.recentlyCompleted.length})
          </span>
        </h2>
        <RunList
          runs={sections.recentlyCompleted}
          empty="No completed or cancelled runs"
        />
      </main>
    </>
  );
}
