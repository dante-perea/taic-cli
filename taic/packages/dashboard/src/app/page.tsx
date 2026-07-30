import { Nav } from "@/components/nav";
import { ErrorBox } from "@/components/error-box";
import { RunList } from "@/components/run-list";
import { createApiClient, TaicApiError } from "@/lib/api";
import {
  autonomyCount,
  partitionRuns,
  summaryLine,
} from "@/lib/runs";

export const dynamic = "force-dynamic";

async function loadHome() {
  const api = createApiClient();
  const [status, runsBody] = await Promise.all([
    api.status(),
    api.listRuns(),
  ]);
  const sections = partitionRuns(runsBody.runs ?? []);
  return { status, sections };
}

export default async function HomePage() {
  let error: string | null = null;
  let data: Awaited<ReturnType<typeof loadHome>> | null = null;

  try {
    data = await loadHome();
  } catch (err) {
    error =
      err instanceof TaicApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : String(err);
  }

  const slots = data?.status.slots ?? { used: 0, max: 5 };
  const units = data ? autonomyCount(slots, data.sections.runningNow) : 0;
  const summary = data
    ? summaryLine({
        slots,
        herdrOk: data.status.herdrOk,
        lastPoll: data.status.lastPoll,
        needsYouCount: data.sections.needsYou.length,
      })
    : "daemon unreachable";

  return (
    <>
      <Nav active="home" />
      <main>
        <h1>Live</h1>
        <p className="summary">{summary}</p>

        {error ? <ErrorBox message={error} /> : null}

        <div className="grid">
          <div className="card">
            <div className="label">Units of autonomy</div>
            <div className="value">{units}</div>
          </div>
          <div className="card">
            <div className="label">Slots</div>
            <div className="value">
              {slots.used}
              <span className="muted" style={{ fontSize: "1rem" }}>
                /{slots.max}
              </span>
            </div>
          </div>
          <div className="card">
            <div className="label">Needs you</div>
            <div className="value">{data?.sections.needsYou.length ?? 0}</div>
          </div>
          <div className="card">
            <div className="label">herdr</div>
            <div className="value sm">
              {data?.status.herdrOk === true
                ? "ok"
                : data?.status.herdrOk === false
                  ? "down"
                  : "—"}
            </div>
          </div>
        </div>

        <h2>
          Running now{" "}
          <span className="section-count">
            ({data?.sections.runningNow.length ?? 0})
          </span>
        </h2>
        <RunList
          runs={data?.sections.runningNow ?? []}
          empty="No active runs"
        />

        <h2>
          Needs you{" "}
          <span className="section-count">
            ({data?.sections.needsYou.length ?? 0})
          </span>
        </h2>
        <RunList
          runs={data?.sections.needsYou ?? []}
          empty="Nothing needs attention"
        />

        <h2>
          Recently completed{" "}
          <span className="section-count">
            ({data?.sections.recentlyCompleted.length ?? 0})
          </span>
        </h2>
        <RunList
          runs={data?.sections.recentlyCompleted ?? []}
          empty="No completed runs yet"
        />
      </main>
    </>
  );
}
