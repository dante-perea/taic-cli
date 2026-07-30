/**
 * Per-issue git worktrees for taic-daemon.
 * Shells out to `git` via execFile (mirror under company repos/, worktrees under runs/).
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, mkdir } from "node:fs/promises";
import path from "node:path";

const execFileAsync = promisify(execFile);

async function git(
  args: string[],
  cwd?: string,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("git", args, {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensure a bare/mirror clone exists at mirrorPath.
 * Clone with --mirror if missing; otherwise fetch --all --prune.
 */
export async function ensureMirror(
  repoUrl: string,
  mirrorPath: string,
): Promise<void> {
  if (await pathExists(mirrorPath)) {
    await git(["fetch", "--all", "--prune"], mirrorPath);
    return;
  }
  await mkdir(path.dirname(mirrorPath), { recursive: true });
  await git(["clone", "--mirror", repoUrl, mirrorPath]);
}

export type CreateIssueWorktreeOpts = {
  mirrorPath: string;
  runsDir: string;
  identifier: string;
};

export type IssueWorktree = {
  worktreePath: string;
  branch: string;
};

/**
 * Create (or re-use) a worktree for a Linear issue identifier.
 * Branch: taic/<identifier>  ·  Path: <runsDir>/<identifier>
 */
export async function createIssueWorktree(
  opts: CreateIssueWorktreeOpts,
): Promise<IssueWorktree> {
  const { mirrorPath, runsDir, identifier } = opts;
  if (!identifier || /[\\/]/.test(identifier)) {
    throw new Error(`invalid issue identifier: ${JSON.stringify(identifier)}`);
  }

  const branch = `taic/${identifier}`;
  const worktreePath = path.join(runsDir, identifier);

  if (await pathExists(worktreePath)) {
    return { worktreePath, branch };
  }

  await mkdir(runsDir, { recursive: true });

  // Prefer creating a new branch; if it already exists (stale), attach worktree to it.
  try {
    await git(
      ["worktree", "add", "-b", branch, worktreePath, "HEAD"],
      mirrorPath,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/already exists/i.test(msg)) throw err;
    await git(["worktree", "add", worktreePath, branch], mirrorPath);
  }

  return { worktreePath, branch };
}
