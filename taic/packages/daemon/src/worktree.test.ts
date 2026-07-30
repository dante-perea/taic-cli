import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile, access, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensureMirror, createIssueWorktree } from "./worktree.js";

const execFileAsync = promisify(execFile);

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

async function git(
  args: string[],
  cwd: string,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("git", args, { cwd, env: gitEnv });
}

describe("worktree manager", () => {
  let root: string;
  let sourceRepo: string;
  let mirrorPath: string;
  let runsDir: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "taic-worktree-"));
    sourceRepo = path.join(root, "source");
    mirrorPath = path.join(root, "mirror.git");
    runsDir = path.join(root, "runs");

    await execFileAsync("git", ["init", "-b", "main", sourceRepo], {
      env: gitEnv,
    });
    await writeFile(path.join(sourceRepo, "README.md"), "# fixture\n");
    await git(["add", "README.md"], sourceRepo);
    await git(["commit", "-m", "initial"], sourceRepo);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("ensureMirror clones a bare mirror and is idempotent on fetch", async () => {
    await ensureMirror(sourceRepo, mirrorPath);
    await access(path.join(mirrorPath, "HEAD"));

    // Second call should fetch without error
    await ensureMirror(sourceRepo, mirrorPath);
    await access(path.join(mirrorPath, "HEAD"));
  });

  it("createIssueWorktree creates worktree + branch for TAIC-1", async () => {
    await ensureMirror(sourceRepo, mirrorPath);

    const result = await createIssueWorktree({
      mirrorPath,
      runsDir,
      identifier: "TAIC-1",
    });

    expect(result.worktreePath).toBe(path.join(runsDir, "TAIC-1"));
    expect(result.branch).toBe("taic/TAIC-1");

    await access(path.join(result.worktreePath, "README.md"));
    const content = await readFile(
      path.join(result.worktreePath, "README.md"),
      "utf8",
    );
    expect(content).toContain("fixture");

    const { stdout: branchOut } = await git(
      ["rev-parse", "--abbrev-ref", "HEAD"],
      result.worktreePath,
    );
    expect(branchOut.trim()).toBe("taic/TAIC-1");

    // Branch exists on the mirror
    const { stdout: showRef } = await git(
      ["show-ref", "--verify", "refs/heads/taic/TAIC-1"],
      mirrorPath,
    );
    expect(showRef).toContain("refs/heads/taic/TAIC-1");
  });

  it("createIssueWorktree is idempotent when worktree already exists", async () => {
    await ensureMirror(sourceRepo, mirrorPath);
    const first = await createIssueWorktree({
      mirrorPath,
      runsDir,
      identifier: "TAIC-1",
    });
    const second = await createIssueWorktree({
      mirrorPath,
      runsDir,
      identifier: "TAIC-1",
    });
    expect(second).toEqual(first);
  });
});
