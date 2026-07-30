import { Nav } from "@/components/nav";
import { ErrorBox } from "@/components/error-box";
import {
  createApiClient,
  TaicApiError,
  type DoctorResponse,
} from "@/lib/api";

export const dynamic = "force-dynamic";

export default async function DoctorPage() {
  let error: string | null = null;
  let doctor: DoctorResponse | null = null;

  try {
    const api = createApiClient();
    doctor = await api.doctor();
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
      <Nav active="doctor" />
      <main>
        <h1>Doctor</h1>
        <p className="summary muted">Health from daemon GET /v1/doctor</p>

        {error ? <ErrorBox message={error} /> : null}

        {doctor ? (
          <>
            <div className="grid">
              <div className="card">
                <div className="label">Overall</div>
                <div
                  className={`value sm ${doctor.ok ? "check-ok" : "check-bad"}`}
                >
                  {doctor.ok ? "healthy" : "unhealthy"}
                </div>
              </div>
              <div className="card">
                <div className="label">Slots</div>
                <div className="value sm">
                  {doctor.slots.used}/{doctor.slots.max}
                </div>
              </div>
              <div className="card">
                <div className="label">Last poll</div>
                <div className="value sm mono" style={{ fontSize: "0.95rem" }}>
                  {doctor.lastPoll ?? "never"}
                </div>
              </div>
            </div>

            <h2>Checks</h2>
            <ul className="list">
              {doctor.checks.map((c) => (
                <li key={c.name}>
                  <div>
                    <span className="title mono">{c.name}</span>
                    {c.detail ? (
                      <div className="meta">{c.detail}</div>
                    ) : null}
                  </div>
                  <span className={c.ok ? "check-ok" : "check-bad"}>
                    {c.ok ? "ok" : "fail"}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </main>
    </>
  );
}
