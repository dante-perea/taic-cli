let meta = #{
    name: "taic-daemon-sdd",
    description: "Subagent-driven implementation of taic-daemon plan (one task per run via args.task)",
    phases: [
        #{ title: "Implement", detail: "Implement one plan task with TDD" },
        #{ title: "Self-check", detail: "Verify tests and report" },
    ],
    when_to_use: "Implement a numbered task from docs/superpowers/plans/2026-07-30-taic-daemon.md",
};

let report_schema = #{
    "type": "object",
    "required": ["status", "summary", "test_summary"],
    "properties": #{
        "status": #{ "type": "string" },
        "summary": #{ "type": "string" },
        "test_summary": #{ "type": "string" },
        "commits": #{ "type": "string" },
        "concerns": #{ "type": "string" },
    },
};

let task_n = if args == () { () } else { args.task };
if task_n == () {
    pause("verification", "Pass args.task as integer 1-12 (plan task number).");
}

phase("Implement");

let prompt = "";
prompt += "You implement Task " + task_n.to_string() + " of the taic-daemon plan.\n";
prompt += "Repo root: /home/ubuntu-nvidia/taic/projects/dev/taic-cli\n";
prompt += "Branch: feat/taic-daemon\n";
prompt += "Plan: docs/superpowers/plans/2026-07-30-taic-daemon.md\n";
prompt += "Spec: docs/superpowers/specs/2026-07-30-taic-daemon-design.md\n";
prompt += "Read the Task " + task_n.to_string() + " section from the plan file (not the whole plan history).\n";
prompt += "Global constraints: binary taic; no Symphony; no Redis; N=5; SQLite; herdr+grok only; Linear blocked-by DAG; worktree per issue; CLI-first; secret strip LINEAR_API_KEY from agent env.\n";
prompt += "Work in packages under taic/ as specified. TDD where the task requires it.\n";
prompt += "If git commit fails for missing user.identity, do not set git config; stage files and report DONE_WITH_CONCERNS.\n";
prompt += "Write full report to /home/ubuntu-nvidia/taic/.superpowers/sdd/2026-07-30-taic-daemon/task-" + task_n.to_string() + "-report.md\n";
prompt += "Return status DONE|DONE_WITH_CONCERNS|BLOCKED, test summary, commits, concerns.\n";

let impl = agent(prompt, #{
    label: "implement-task-" + task_n.to_string(),
    capability_mode: "all",
    output_schema: report_schema,
});

phase("Self-check");
if impl == () || !impl.success {
    complete(#{ summary: "implementer failed", status: "BLOCKED", detail: impl });
}

complete(#{
    summary: "Task " + task_n.to_string() + " implementer finished",
    result: impl.output,
});
