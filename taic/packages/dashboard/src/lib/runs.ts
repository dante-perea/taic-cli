/**
 * Partition runs for dashboard sections: running now / completed / needs you.
 */

import type { RunRecord, RunStatus } from "./api";

/** Active work occupying a slot or about to. */
export const RUNNING_NOW_STATUSES: readonly RunStatus[] = [
  "queued",
  "starting",
  "running",
] as const;

/** Human attention: blocked agents or failed runs. */
export const NEEDS_YOU_STATUSES: readonly RunStatus[] = [
  "blocked",
  "failed",
] as const;

export const COMPLETED_STATUSES: readonly RunStatus[] = [
  "completed",
  "cancelled",
] as const;

export type RunSections = {
  runningNow: RunRecord[];
  recentlyCompleted: RunRecord[];
  needsYou: RunRecord[];
};

function sortByRecency(a: RunRecord, b: RunRecord): number {
  const ta =
    Date.parse(a.lastEventAt ?? a.endedAt ?? a.startedAt ?? "") || 0;
  const tb =
    Date.parse(b.lastEventAt ?? b.endedAt ?? b.startedAt ?? "") || 0;
  return tb - ta;
}

export function partitionRuns(runs: RunRecord[]): RunSections {
  const runningNow: RunRecord[] = [];
  const recentlyCompleted: RunRecord[] = [];
  const needsYou: RunRecord[] = [];

  for (const run of runs) {
    if ((RUNNING_NOW_STATUSES as readonly string[]).includes(run.status)) {
      runningNow.push(run);
    } else if ((NEEDS_YOU_STATUSES as readonly string[]).includes(run.status)) {
      needsYou.push(run);
    } else if (
      (COMPLETED_STATUSES as readonly string[]).includes(run.status)
    ) {
      recentlyCompleted.push(run);
    }
  }

  runningNow.sort(sortByRecency);
  needsYou.sort(sortByRecency);
  recentlyCompleted.sort(sortByRecency);

  return {
    runningNow,
    recentlyCompleted: recentlyCompleted.slice(0, 20),
    needsYou,
  };
}

/** Units of autonomy ≈ concurrent active agent slots in use. */
export function autonomyCount(
  slots: { used: number; max: number },
  runningNow?: RunRecord[],
): number {
  if (typeof slots.used === "number") {
    return slots.used;
  }
  return runningNow?.length ?? 0;
}

export function summaryLine(opts: {
  slots: { used: number; max: number };
  herdrOk: boolean | null;
  lastPoll: string | null;
  needsYouCount: number;
}): string {
  const herdr =
    opts.herdrOk === true
      ? "herdr ok"
      : opts.herdrOk === false
        ? "herdr down"
        : "herdr unknown";
  const poll = opts.lastPoll
    ? `last poll ${opts.lastPoll}`
    : "never polled";
  const needs =
    opts.needsYouCount > 0
      ? `${opts.needsYouCount} need${opts.needsYouCount === 1 ? "s" : ""} you`
      : "no blockers";
  return `${opts.slots.used}/${opts.slots.max} slots · ${herdr} · ${poll} · ${needs}`;
}

export function displayTitle(run: RunRecord): string {
  if (run.issueTitle && run.issueTitle.trim().length > 0) {
    return `${run.issueIdentifier}: ${run.issueTitle}`;
  }
  return run.issueIdentifier || run.id;
}
